from __future__ import annotations

import posixpath
import re
import threading
from dataclasses import dataclass
from enum import StrEnum
from pathlib import PurePosixPath

import tree_sitter_bash as _tsbash
from tree_sitter import Language, Node, Parser

_BASH_LANGUAGE = Language(_tsbash.language())
_PARSER_LOCAL = threading.local()


def _get_bash_parser() -> Parser:
    parser = getattr(_PARSER_LOCAL, "parser", None)
    if parser is None:
        parser = Parser(_BASH_LANGUAGE)
        _PARSER_LOCAL.parser = parser
    return parser


class ShellAction(StrEnum):
    ALLOW = "allow"
    REQUIRE_APPROVAL = "require_approval"
    BLOCK = "block"

@dataclass(frozen=True)
class ShellVerdict:
    action: ShellAction
    reason: str

def _ask(reason: str) -> ShellVerdict:
    return ShellVerdict(ShellAction.REQUIRE_APPROVAL, reason)

def _block(reason: str) -> ShellVerdict:
    return ShellVerdict(ShellAction.BLOCK, reason)


_ALLOW = ShellVerdict(ShellAction.ALLOW, "Safe command allowed.")
_GOV_VERDICT = _ask("Modifying governance or verification files requires approval")
_RANK = {ShellAction.ALLOW: 0, ShellAction.REQUIRE_APPROVAL: 1, ShellAction.BLOCK: 2}
_HARD_BLOCK = frozenset({"sudo", "su", "doas", "pkexec", "mkfs", "fdisk", "parted", "sfdisk"})
_SHELLS = frozenset({"sh", "bash", "zsh", "dash", "ksh"})
_WRAPPERS = frozenset({"env", "command", "nohup", "nice", "stdbuf", "timeout", "time"})
_SAFE_ENV = frozenset({".env.example", ".env.sample", ".env.template"})
_GIT_DESTRUCTIVE = frozenset({"push", "clean", "rebase", "force-push"})
_GIT_VAL_FLAGS = frozenset({"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"})
_MUTATING_BINS = frozenset(
    {"cp", "mv", "tee", "install", "truncate", "touch", "chmod", "ln", "sed", "perl"}
)
_READ_ONLY_BINS = frozenset({
    "ls", "pwd", "cd", "true", "cat", "head", "tail", "wc", "grep", "rg", "find", "tree",
    "file", "stat", "du", "df", "which", "echo", "sort", "uniq", "cut",
    "diff", "basename", "dirname", "realpath",
})
_FIND_MUTATING_FLAGS = frozenset(
    {"-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprintf", "-fls"}
)
_GIT_RO_SUBS = frozenset(
    {"status", "diff", "log", "show", "rev-parse", "ls-files", "blame", "grep"}
)
_GIT_RO_VAL_FLAGS = frozenset({"-C", "--git-dir", "--work-tree", "--namespace"})
_GIT_BRANCH_RO_FLAGS = frozenset(
    {"-a", "--all", "-r", "--remotes", "-v", "-vv", "--verbose", "--list", "--show-current"}
)
_WORDS = frozenset({"word", "string", "raw_string", "concatenation"})
_SKIP_CHILDREN = frozenset({"variable_assignment", "file_redirect", "herestring_redirect"})
_REDIRECT_OPS = frozenset({">", ">>", "&>", "&>>", ">|", "<>"})
_WIPES = frozenset({"/", "/*", "~", "~/", "~/*", "$HOME", "${HOME}", "$HOME/*"})
_FORK_BOMB_RE = re.compile(r":\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:")
_VERIFY_RE = re.compile("|".join((
    r"(?:^|[;&|\s/])pytest(?:\s|$)|\bpython[0-9.]*\s+-m\s+(?:pytest|unittest|mypy)\b",
    r"(?:^|[;&|\s/])(?:ruff|mypy|pyright|flake8|black\s+--check)(?:\s|$)",
    r"\b(?:npm|pnpm|yarn|bun)\s+(?:test|run\s+(?:test|typecheck|lint|check|build))\b",
    r"(?:^|[;&|\s/])(?:oxlint|stylelint)(?:\s|$)",
    r"\bnpx\s+(?:vitest|jest|tsc|eslint|oxlint|stylelint|biome|playwright|astryx\s+doctor)\b",
    r"\bcargo\s+(?:test|check|clippy)\b|\bgo\s+(?:test|vet)\b|\bmake\s+(?:test|check|lint|verify)\b",
)))
_RULE_NAMES = frozenset({
    "review.md", "claude.md", "agents.md",
    "test_architecture_boundaries.py", "architectureboundaries.test.ts",
})
_RULE_DIRS = frozenset({".github", ".github/workflows", ".claude", ".claude/hooks"})
_SECRET_RULES = (
    (re.compile(r"(Bearer\s+)[A-Za-z0-9._\-]{6,}", re.IGNORECASE), r"\1[REDACTED]"),
    (re.compile(r"(Authorization\s*:\s*(?:Basic|Digest|Token)\s+)\S+", re.I), r"\1[REDACTED]"),
    (re.compile(r"\bsk-[A-Za-z0-9_\-]{8,}\b"), "[REDACTED]"),
    (re.compile(r"\bAIza[A-Za-z0-9_\-]{8,}\b"), "[REDACTED]"),
    (re.compile(r"\bghp_[A-Za-z0-9]{8,}\b"), "[REDACTED]"),
)


def _unquote(token: str) -> str:
    s = token.strip()
    return s[1:-1] if len(s) >= 2 and s[0] == s[-1] and s[0] in {'"', "'"} else s

def _text(src: bytes, node: Node) -> str:
    return src[node.start_byte : node.end_byte].decode("utf-8", errors="replace")

def _cmd_tokens(cmd_node: Node, src: bytes) -> list[str]:
    return [_unquote(_text(src, c)) for c in cmd_node.children if c.type not in _SKIP_CHILDREN]

def _check_sensitive(raw_token: str) -> ShellVerdict | None:
    if not (norm := _unquote(raw_token).replace("\\", "/")):
        return None
    if "../../" in norm or norm == "../..":
        return _block("Parent directory escape traversal is blocked")
    for cand in ([norm, _unquote(norm.split("=", 1)[1])] if "=" in norm else [norm]):
        if not (clean := cand.rstrip("/")):
            continue
        if clean.endswith("/etc/shadow"):
            return _block("Shadow password file access is blocked")
        parts = [p for p in clean.split("/") if p]
        if ".ssh" in parts or clean in {"~/.ssh", ".ssh"}:
            return _block("SSH private key access is blocked")
        leaf = (parts[-1] if parts else clean).lower()
        if (leaf == ".env" or leaf.startswith(".env.")) and leaf not in _SAFE_ENV:
            return _block("Sensitive .env access is blocked")
    return None

def _unwrap(tokens: list[str]) -> list[str]:
    idx, n = 0, len(tokens)
    while idx < n:
        head = tokens[idx]
        if "=" in head and not head.startswith("-") and "/" not in head.split("=", 1)[0]:
            idx += 1
            continue
        if (exe := PurePosixPath(head).name) not in _WRAPPERS:
            break
        idx += 1
        while idx < n and tokens[idx].startswith("-"):
            has_val = exe == "timeout" and tokens[idx] in {"-k", "-s", "--kill-after", "--signal"}
            idx += 2 if has_val and idx + 1 < n else 1
        idx += int(exe == "timeout" and idx < n)
        while idx < n and "=" in tokens[idx] and not tokens[idx].startswith("-"):
            idx += 1
    return tokens[idx:]

def _is_root_wipe(args: list[str]) -> bool:
    dd = args.index("--") if "--" in args else len(args)
    pos = [a for a in args[:dd] if not a.startswith("-")] + args[dd + 1 :]
    has_rf = any(
        a in {"--recursive", "--force", "--no-preserve-root"}
        or (a.startswith("-") and not a.startswith("--") and any(c in a[1:] for c in "rRf"))
        for a in args[:dd]
    )
    return has_rf and any(_unquote(t).strip() in _WIPES for t in pos)

def _classify_git(args: list[str]) -> ShellVerdict | None:
    idx = 0
    while idx < len(args):
        tok = args[idx]
        if tok in _GIT_VAL_FLAGS:
            idx += 2
        elif tok.startswith("-"):
            idx += 1
        else:
            rest = args[idx + 1 :]
            if tok in _GIT_DESTRUCTIVE:
                return _ask("Mutating git remote/history command requires approval")
            if tok == "reset" and any(a in {"--hard", "--merge"} for a in rest):
                return _ask("Hard git reset discards uncommitted changes and requires approval")
            if tok == "checkout" and any(a in {"--", "-f", "--force"} for a in rest):
                return _ask("Discarding working tree changes requires approval")
            if tok == "restore" and "--staged" not in rest and "-S" not in rest:
                return _ask("Discarding working tree changes requires approval")
            if tok == "branch" and "-D" in rest:
                return _ask("Force-deleting a git branch requires approval")
            if tok == "stash" and any(a in {"drop", "clear"} for a in rest):
                return _ask("Dropping stashed changes requires approval")
            return None
    return None


def _is_git_read_only(args: list[str]) -> bool:
    idx = 0
    while idx < len(args):
        tok = args[idx]
        if tok in _GIT_RO_VAL_FLAGS:
            if idx + 1 >= len(args):
                return False
            idx += 2
        elif tok.startswith("-"):
            if tok in {"-c", "--config-env"} or tok.startswith(("--exec-path", "-c=")):
                return False
            idx += 1
        else:
            rest = args[idx + 1 :]
            if tok in _GIT_RO_SUBS:
                return not any(
                    a == "--output" or a.startswith("--output=") or a == "--ext-diff"
                    for a in rest
                )
            if tok == "branch":
                return all(a in _GIT_BRANCH_RO_FLAGS for a in rest)
            return False
    return False


def _is_read_only_cmd(tokens: list[str]) -> bool:
    if not tokens:
        return False
    exe, args = PurePosixPath(tokens[0]).name, tokens[1:]
    if exe == "git":
        return _is_git_read_only(args)
    if exe in {"oxlint", "stylelint"}:
        return "--fix" not in args and not any(a.startswith("--fix-") for a in args)
    if exe not in _READ_ONLY_BINS:
        return False
    if exe == "find":
        return not any(
            a in _FIND_MUTATING_FLAGS or a.startswith(("-exec", "-ok", "-fprint"))
            for a in args
        )
    if exe == "sort":
        return not any(a == "-o" or a.startswith("--output") for a in args)
    return True


class ShellGuard:
    def evaluate(self, command: str, mode: str, *, plan_approved: bool = False) -> ShellVerdict:
        if not (norm := command.strip()):
            return _block("Empty command is not allowed")
        if mode == "ask":
            return _block("Shell execution is disabled in Ask mode.")
        if (verdict := self._eval_ast(norm, depth=0)).action != ShellAction.ALLOW:
            return verdict
        if mode == "plan" and not plan_approved:
            return _ask("Plan mode requires explicit approval before running shell commands.")
        if mode == "approve":
            if self.is_read_only_command(norm):
                return _ALLOW
            return _ask(
                "Ask before edits mode requires approval before running shell commands."
            )
        return _ALLOW

    @staticmethod
    def _stricter(cur: ShellVerdict, cand: ShellVerdict | None) -> ShellVerdict:
        return cand if cand is not None and _RANK[cand.action] > _RANK[cur.action] else cur

    def _eval_ast(self, script: str, *, depth: int) -> ShellVerdict:
        if _FORK_BOMB_RE.search(script):
            return _block("Fork bomb pattern is blocked")
        src = script.encode("utf-8", errors="replace")
        best, stack = _ALLOW, [_get_bash_parser().parse(src).root_node]
        while stack and best.action != ShellAction.BLOCK:
            node = stack.pop()
            stack.extend(reversed(node.children))
            if node.type in _WORDS:
                best = self._stricter(best, _check_sensitive(_text(src, node)))
            elif node.type == "pipeline":
                heads = [
                    PurePosixPath(u[0]).name if (u := _unwrap(_cmd_tokens(c, src))) else ""
                    for c in node.children if c.type == "command"
                ]
                if (
                    len(heads) >= 2
                    and any(h in {"curl", "wget", "base64"} for h in heads[:-1])
                    and any(h in _SHELLS for h in heads[1:])
                ):
                    return _block("Piping remote or decoded scripts to shell is blocked")
            elif node.type == "file_redirect" and any(
                _text(src, c) in _REDIRECT_OPS for c in node.children
            ) and any(
                c.type in _WORDS and self.is_verifier_rule_path(_unquote(_text(src, c)))
                for c in node.children
            ):
                best = self._stricter(best, _GOV_VERDICT)
            elif node.type == "command":
                for tok in (raw := _cmd_tokens(node, src)):
                    best = self._stricter(best, _check_sensitive(tok))
                if best.action != ShellAction.BLOCK and (tokens := _unwrap(raw)):
                    best = self._stricter(best, self._eval_cmd(tokens, depth=depth))
        return best

    def _eval_cmd(self, tokens: list[str], *, depth: int) -> ShellVerdict | None:
        exe, args = PurePosixPath(tokens[0]).name, tokens[1:]
        if exe in _HARD_BLOCK or exe.startswith("mkfs."):
            return _block(f"Privileged or disk formatting command ({exe}) is blocked")
        if exe == "dd" and any(a.startswith(("if=", "of=")) or "/dev/" in a for a in args):
            return _block("Raw disk write (dd) is blocked")
        if exe in _SHELLS and depth < 4:
            for idx, tok in enumerate(args):
                if tok == "--":
                    break
                if tok.startswith("-") and not tok.startswith("--") and "c" in tok[1:]:
                    sub_s = _unquote(args[idx + 1]) if idx + 1 < len(args) else ""
                    return self._eval_ast(sub_s, depth=depth + 1) if idx + 1 < len(args) else None
        if exe == "xargs" and args and depth < 4:
            sub = 0
            while sub < len(args) and args[sub].startswith("-"):
                sub += 2 if args[sub] in {"-I", "-L", "-n", "-P", "-s", "-d", "-E"} else 1
            return self._eval_cmd(args[sub:], depth=depth + 1) if sub < len(args) else None
        if exe in {"rm", "rmdir", "unlink"}:
            if exe == "rm" and _is_root_wipe(args):
                return _block("Root/home wipe is blocked")
            return _ask("File/directory deletion requires approval")
        if exe == "chown":
            return _ask("Ownership change requires approval")
        if exe == "git" and (gv := _classify_git(args)) is not None:
            return gv
        if exe in _MUTATING_BINS and any(
            not a.startswith("-") and self.is_verifier_rule_path(a) for a in args
        ):
            return _GOV_VERDICT
        return None

    @staticmethod
    def is_read_only_command(command: str) -> bool:
        """Return True strictly when *command* is a side-effect-free inspection command."""
        if not (norm := command.strip()):
            return False
        src = norm.encode("utf-8", errors="replace")
        root = _get_bash_parser().parse(src).root_node
        if root.has_error:
            return False
        cmd_count = 0
        stack = [root]
        while stack:
            node = stack.pop()
            if node.type == "ERROR" or node.has_error:
                return False
            if node.type == "process_substitution" and _text(src, node).startswith(">"):
                return False
            if node.type == "file_redirect" and any(
                c.type not in _WORDS and c.type != "file_descriptor" and ">" in _text(src, c)
                for c in node.children
            ):
                return False
            if node.type == "command":
                cmd_count += 1
                if not (tokens := _unwrap(_cmd_tokens(node, src))) or not _is_read_only_cmd(tokens):
                    return False
            stack.extend(reversed(node.children))
        return cmd_count > 0

    @staticmethod
    def is_verification_command(command: str) -> bool:
        return bool(norm := command.strip()) and bool(_VERIFY_RE.search(norm))

    @staticmethod
    def is_verifier_rule_path(virtual_or_rel_path: str) -> bool:
        if not (raw := virtual_or_rel_path.strip().replace("\\", "/")):
            return False
        norm = posixpath.normpath("/" + raw.lstrip("/")).lstrip("/")
        if not norm or norm == "." or norm.startswith(("artifacts/", "memories/", "skills/")):
            return False
        low = norm.lower()
        is_wf = low.startswith((".github/workflows/", ".claude/hooks/"))
        return low in _RULE_DIRS or is_wf or low.rsplit("/", 1)[-1] in _RULE_NAMES

    def scrub_output(self, text: str, extra_secrets: tuple[str, ...] = ()) -> str:
        cleaned = text
        for secret in extra_secrets:
            if secret and len(secret) >= 4:
                cleaned = cleaned.replace(secret, "[REDACTED]")
        for pattern, repl in _SECRET_RULES:
            cleaned = pattern.sub(repl, cleaned)
        return cleaned
