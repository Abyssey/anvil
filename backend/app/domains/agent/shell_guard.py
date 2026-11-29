"""Bash AST-backed 2-tier ShellGuard policy, verification classifier, and secret scrubbing."""

from __future__ import annotations

import posixpath
import re
from dataclasses import dataclass
from enum import StrEnum
from pathlib import PurePosixPath

import tree_sitter_bash as _tsbash
from tree_sitter import Language, Node, Parser

_BASH_LANGUAGE = Language(_tsbash.language())
_BASH_PARSER = Parser(_BASH_LANGUAGE)


class ShellAction(StrEnum):
    ALLOW = "allow"
    REQUIRE_APPROVAL = "require_approval"
    BLOCK = "block"


@dataclass(frozen=True)
class ShellVerdict:
    action: ShellAction
    reason: str


_ACTION_RANK: dict[ShellAction, int] = {
    ShellAction.ALLOW: 0,
    ShellAction.REQUIRE_APPROVAL: 1,
    ShellAction.BLOCK: 2,
}

_HARD_BLOCK_BINARIES: frozenset[str] = frozenset(
    {"sudo", "su", "doas", "pkexec", "mkfs", "fdisk", "parted", "sfdisk"}
)
_REMOTE_FETCHERS: frozenset[str] = frozenset({"curl", "wget"})
_SHELL_INTERPRETERS: frozenset[str] = frozenset({"sh", "bash", "zsh", "dash", "ksh"})
_COMMAND_WRAPPERS: frozenset[str] = frozenset(
    {"env", "command", "nohup", "nice", "stdbuf", "timeout", "time"}
)
_SAFE_ENV_TEMPLATES: frozenset[str] = frozenset(
    {".env.example", ".env.sample", ".env.template"}
)
_GIT_DESTRUCTIVE_SUBCOMMANDS: frozenset[str] = frozenset(
    {"push", "reset", "clean", "rebase", "force-push"}
)
_GIT_VALUE_FLAGS: frozenset[str] = frozenset(
    {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"}
)
_FILE_MUTATING_BINARIES: frozenset[str] = frozenset(
    {"cp", "mv", "tee", "install", "truncate", "touch", "chmod", "ln", "sed", "perl"}
)

_FORK_BOMB_RE = re.compile(r":\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:")

_VERIFICATION_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"(?:^|[;&|\s/])pytest(?:\s|$)"),
    re.compile(r"\bpython[0-9.]*\s+-m\s+(?:pytest|unittest|mypy)\b"),
    re.compile(r"(?:^|[;&|\s/])(?:ruff|mypy|pyright|flake8|black\s+--check)(?:\s|$)"),
    re.compile(r"\b(?:npm|pnpm|yarn|bun)\s+(?:test|run\s+(?:test|typecheck|lint|check|build))\b"),
    re.compile(r"\bnpx\s+(?:vitest|jest|tsc|eslint|biome|playwright|astryx\s+doctor)\b"),
    re.compile(r"\bcargo\s+(?:test|check|clippy)\b"),
    re.compile(r"\bgo\s+(?:test|vet)\b"),
    re.compile(r"\bmake\s+(?:test|check|lint|verify)\b"),
)

_VERIFIER_RULE_EXACT_NAMES: frozenset[str] = frozenset(
    {
        "review.md",
        "claude.md",
        "agents.md",
        "test_architecture_boundaries.py",
    }
)

_VERIFIER_RULE_DIRS: frozenset[str] = frozenset(
    {
        ".github",
        ".github/workflows",
        ".claude",
        ".claude/hooks",
    }
)

_VERIFIER_RULE_PREFIXES: tuple[str, ...] = (
    ".github/workflows/",
    ".claude/hooks/",
)

_SECRET_OUTPUT_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"(Bearer\s+)[A-Za-z0-9._\-]{6,}", re.IGNORECASE),
    re.compile(r"(Authorization\s*:\s*(?:Basic|Digest|Token)\s+)\S+", re.IGNORECASE),
    re.compile(r"\bsk-[A-Za-z0-9_\-]{8,}\b"),
    re.compile(r"\bAIza[A-Za-z0-9_\-]{8,}\b"),
    re.compile(r"\bghp_[A-Za-z0-9]{8,}\b"),
)


def _unquote(token: str) -> str:
    stripped = token.strip()
    if len(stripped) >= 2 and stripped[0] == stripped[-1] and stripped[0] in {'"', "'"}:
        return stripped[1:-1]
    return stripped


def _node_text(src: bytes, node: Node) -> str:
    return src[node.start_byte : node.end_byte].decode("utf-8", errors="replace")


def _check_sensitive_token(raw_token: str) -> ShellVerdict | None:
    token = _unquote(raw_token)
    if not token:
        return None
    normalized = token.replace("\\", "/")
    if "../../" in normalized or normalized == "../..":
        return ShellVerdict(ShellAction.BLOCK, "Parent directory escape traversal is blocked")

    # Strip leading var= prefix such as FOO=.env or --env-file=.env
    candidates = [normalized]
    if "=" in normalized:
        candidates.append(_unquote(normalized.split("=", 1)[1]))

    for cand in candidates:
        clean = cand.rstrip("/")
        if not clean:
            continue
        if clean == "/etc/shadow" or clean.endswith("/etc/shadow"):
            return ShellVerdict(ShellAction.BLOCK, "Shadow password file access is blocked")
        parts = [p for p in clean.split("/") if p]
        if ".ssh" in parts or clean in {"~/.ssh", ".ssh"}:
            return ShellVerdict(ShellAction.BLOCK, "SSH private key access is blocked")
        leaf = parts[-1].lower() if parts else clean.lower()
        if (leaf == ".env" or leaf.startswith(".env.")) and leaf not in _SAFE_ENV_TEMPLATES:
            return ShellVerdict(ShellAction.BLOCK, "Sensitive .env access is blocked")
    return None


def _unwrap_command_tokens(tokens: list[str]) -> list[str]:
    idx = 0
    n = len(tokens)
    while idx < n:
        head = tokens[idx]
        # Skip inline VAR=val prefixes
        if "=" in head and not head.startswith("-") and "/" not in head.split("=", 1)[0]:
            idx += 1
            continue
        exe = PurePosixPath(head).name
        if exe not in _COMMAND_WRAPPERS:
            break
        idx += 1
        # Skip wrapper flags (and timeout's duration positional arg)
        while idx < n and tokens[idx].startswith("-"):
            flag = tokens[idx]
            idx += 1
            if exe == "timeout" and flag in {"-k", "-s", "--kill-after", "--signal"} and idx < n:
                idx += 1
        if exe == "timeout" and idx < n:
            idx += 1
        while idx < n and "=" in tokens[idx] and not tokens[idx].startswith("-"):
            idx += 1
    return tokens[idx:]


def _is_root_or_home_wipe(args: list[str]) -> bool:
    has_recursive_or_force = False
    targets: list[str] = []
    after_double_dash = False
    for arg in args:
        if arg == "--":
            after_double_dash = True
            continue
        if not after_double_dash and arg.startswith("-"):
            is_long_force = arg in {"--recursive", "--force", "--no-preserve-root"}
            is_short_force = not arg.startswith("--") and any(
                ch in arg[1:] for ch in ("r", "R", "f")
            )
            if is_long_force or is_short_force:
                has_recursive_or_force = True
            continue
        targets.append(_unquote(arg))

    if not has_recursive_or_force:
        return False
    for t in targets:
        cleaned = t.strip()
        if cleaned in {"/", "/*", "~", "~/", "~/*", "$HOME", "${HOME}", "$HOME/*"}:
            return True
    return False


def _classify_git_tokens(args: list[str]) -> ShellVerdict | None:
    idx = 0
    n = len(args)
    subcmd: str | None = None
    sub_args: list[str] = []
    while idx < n:
        tok = args[idx]
        if subcmd is None:
            if tok in _GIT_VALUE_FLAGS:
                idx += 2
                continue
            if tok.startswith(("--git-dir=", "--work-tree=", "--namespace=", "-C", "-c")):
                idx += 1
                continue
            if tok.startswith("-"):
                idx += 1
                continue
            subcmd = tok
            sub_args = args[idx + 1 :]
            break
        idx += 1

    if subcmd is None:
        return None
    if subcmd in _GIT_DESTRUCTIVE_SUBCOMMANDS:
        return ShellVerdict(
            ShellAction.REQUIRE_APPROVAL,
            "Mutating git remote/history command requires approval",
        )
    if subcmd == "checkout" and "--" in sub_args:
        return ShellVerdict(
            ShellAction.REQUIRE_APPROVAL,
            "Discarding working tree changes requires approval",
        )
    if subcmd == "restore" and "--staged" not in sub_args and "-S" not in sub_args:
        return ShellVerdict(
            ShellAction.REQUIRE_APPROVAL,
            "Discarding working tree changes requires approval",
        )
    return None


def _extract_inline_shell_script(args: list[str]) -> str | None:
    for idx, tok in enumerate(args):
        if tok == "--":
            break
        if (
            tok.startswith("-")
            and not tok.startswith("--")
            and "c" in tok[1:]
            and idx + 1 < len(args)
        ):
            return _unquote(args[idx + 1])
    return None


def _command_head_executable(cmd_node: Node, src: bytes) -> str:
    tokens: list[str] = []
    for child in cmd_node.children:
        if child.type in {"variable_assignment", "file_redirect", "herestring_redirect"}:
            continue
        tokens.append(_unquote(_node_text(src, child)))
    unwrapped = _unwrap_command_tokens(tokens)
    return PurePosixPath(unwrapped[0]).name if unwrapped else ""


class ShellGuard:
    """Evaluates shell commands via tree-sitter-bash AST against deny rules and HITL gates."""

    def evaluate(
        self,
        command: str,
        mode: str,
        *,
        plan_approved: bool = False,
    ) -> ShellVerdict:
        normalized = command.strip()
        if not normalized:
            return ShellVerdict(ShellAction.BLOCK, "Empty command is not allowed")

        if mode == "ask":
            return ShellVerdict(
                ShellAction.BLOCK,
                "Shell execution is disabled in Ask mode.",
            )

        verdict = self._evaluate_ast(normalized, depth=0)
        if verdict.action != ShellAction.ALLOW:
            return verdict

        if mode == "plan" and not plan_approved:
            return ShellVerdict(
                ShellAction.REQUIRE_APPROVAL,
                "Plan mode requires explicit approval before running shell commands.",
            )

        return ShellVerdict(ShellAction.ALLOW, "Safe command allowed.")

    def _pick_stricter(self, current: ShellVerdict, candidate: ShellVerdict | None) -> ShellVerdict:
        if candidate is None:
            return current
        if _ACTION_RANK[candidate.action] > _ACTION_RANK[current.action]:
            return candidate
        return current

    def _evaluate_ast(self, script: str, *, depth: int) -> ShellVerdict:
        if _FORK_BOMB_RE.search(script):
            return ShellVerdict(ShellAction.BLOCK, "Fork bomb pattern is blocked")

        src = script.encode("utf-8", errors="replace")
        tree = _BASH_PARSER.parse(src)
        best = ShellVerdict(ShellAction.ALLOW, "Safe command allowed.")

        stack: list[Node] = [tree.root_node]
        while stack:
            node = stack.pop()
            # Push children in reverse so traversal stays left-to-right
            for child in reversed(node.children):
                stack.append(child)

            if node.type in {"word", "string", "raw_string", "concatenation"}:
                best = self._pick_stricter(best, _check_sensitive_token(_node_text(src, node)))
                if best.action == ShellAction.BLOCK:
                    return best

            elif node.type == "pipeline":
                cmd_children = [c for c in node.children if c.type == "command"]
                if len(cmd_children) >= 2:
                    heads = [_command_head_executable(c, src) for c in cmd_children]
                    has_fetcher = any(h in _REMOTE_FETCHERS or h == "base64" for h in heads[:-1])
                    has_shell_sink = any(h in _SHELL_INTERPRETERS for h in heads[1:])
                    if has_fetcher and has_shell_sink:
                        return ShellVerdict(
                            ShellAction.BLOCK,
                            "Piping remote or decoded scripts to shell is blocked",
                        )

            elif node.type == "file_redirect":
                # Check redirect target against sensitive paths & governance rule paths
                redirect_ops = {">", ">>", "&>", "&>>", ">|", "<>"}
                saw_write_op = any(_node_text(src, c) in redirect_ops for c in node.children)
                for c in node.children:
                    if c.type in {"word", "string", "raw_string", "concatenation"}:
                        target_str = _unquote(_node_text(src, c))
                        best = self._pick_stricter(best, _check_sensitive_token(target_str))
                        if best.action == ShellAction.BLOCK:
                            return best
                        if saw_write_op and self.is_verifier_rule_path(target_str):
                            best = self._pick_stricter(
                                best,
                                ShellVerdict(
                                    ShellAction.REQUIRE_APPROVAL,
                                    "Modifying governance or verification files requires approval",
                                ),
                            )

            elif node.type == "command":
                raw_tokens: list[str] = []
                for c in node.children:
                    if c.type in {"variable_assignment", "file_redirect", "herestring_redirect"}:
                        continue
                    raw_tokens.append(_unquote(_node_text(src, c)))

                for tok in raw_tokens:
                    best = self._pick_stricter(best, _check_sensitive_token(tok))
                    if best.action == ShellAction.BLOCK:
                        return best

                tokens = _unwrap_command_tokens(raw_tokens)
                if not tokens:
                    continue
                v = self._evaluate_command_tokens(tokens, depth=depth)
                best = self._pick_stricter(best, v)
                if best.action == ShellAction.BLOCK:
                    return best

        return best

    def _evaluate_command_tokens(self, tokens: list[str], *, depth: int) -> ShellVerdict | None:
        exe = PurePosixPath(tokens[0]).name
        args = tokens[1:]

        if exe in _HARD_BLOCK_BINARIES or exe.startswith("mkfs."):
            return ShellVerdict(
                ShellAction.BLOCK,
                f"Privileged or disk formatting command ({exe}) is blocked",
            )

        if exe == "dd" and any(
            a.startswith(("if=", "of=")) or "/dev/" in a for a in args
        ):
            return ShellVerdict(ShellAction.BLOCK, "Raw disk write (dd) is blocked")

        if exe in _SHELL_INTERPRETERS and depth < 4:
            inline = _extract_inline_shell_script(args)
            if inline:
                return self._evaluate_ast(inline, depth=depth + 1)

        if exe == "xargs" and args:
            # Strip xargs options to inspect invoked target command
            sub_idx = 0
            while sub_idx < len(args) and args[sub_idx].startswith("-"):
                if args[sub_idx] in {"-I", "-L", "-n", "-P", "-s", "-d", "-E"}:
                    sub_idx += 2
                else:
                    sub_idx += 1
            if sub_idx < len(args) and depth < 4:
                return self._evaluate_command_tokens(args[sub_idx:], depth=depth + 1)

        if exe in {"rm", "rmdir", "unlink"}:
            if exe == "rm" and _is_root_or_home_wipe(args):
                return ShellVerdict(ShellAction.BLOCK, "Root/home wipe is blocked")
            return ShellVerdict(
                ShellAction.REQUIRE_APPROVAL,
                "File/directory deletion requires approval",
            )

        if exe == "chown":
            return ShellVerdict(ShellAction.REQUIRE_APPROVAL, "Ownership change requires approval")

        if exe == "git":
            git_verdict = _classify_git_tokens(args)
            if git_verdict is not None:
                return git_verdict

        if exe in _FILE_MUTATING_BINARIES:
            for arg in args:
                if not arg.startswith("-") and self.is_verifier_rule_path(arg):
                    return ShellVerdict(
                        ShellAction.REQUIRE_APPROVAL,
                        "Modifying governance or verification files requires approval",
                    )

        return None

    @staticmethod
    def is_verification_command(command: str) -> bool:
        """Return True if the command runs an automated test, lint, typecheck, or build gate."""
        normalized = command.strip()
        if not normalized:
            return False
        return any(pattern.search(normalized) for pattern in _VERIFICATION_PATTERNS)

    @staticmethod
    def is_verifier_rule_path(virtual_or_rel_path: str) -> bool:
        """Return True if a workspace path is a governance/review/architecture check file.

        Prevents an autonomous agent from silently rewriting the rules or gates that judge its work.
        Virtual paths under `/artifacts/`, `/memories/`, and `/skills/` are excluded.
        """
        raw = virtual_or_rel_path.strip().replace("\\", "/")
        if not raw:
            return False
        norm = posixpath.normpath("/" + raw.lstrip("/")).lstrip("/")
        if not norm or norm == "." or norm.startswith(("artifacts/", "memories/", "skills/")):
            return False
        lower = norm.lower()
        if lower in _VERIFIER_RULE_DIRS:
            return True
        if any(lower.startswith(prefix) for prefix in _VERIFIER_RULE_PREFIXES):
            return True
        basename = lower.rsplit("/", 1)[-1]
        return basename in _VERIFIER_RULE_EXACT_NAMES

    def scrub_output(self, text: str, extra_secrets: tuple[str, ...] = ()) -> str:
        """Mask known API key/token patterns and request-scoped secrets from shell output."""
        cleaned = text
        for secret in extra_secrets:
            if secret and len(secret) >= 4:
                cleaned = cleaned.replace(secret, "[REDACTED]")
        cleaned = _SECRET_OUTPUT_PATTERNS[0].sub(r"\1[REDACTED]", cleaned)
        cleaned = _SECRET_OUTPUT_PATTERNS[1].sub(r"\1[REDACTED]", cleaned)
        for pattern in _SECRET_OUTPUT_PATTERNS[2:]:
            cleaned = pattern.sub("[REDACTED]", cleaned)
        return cleaned
