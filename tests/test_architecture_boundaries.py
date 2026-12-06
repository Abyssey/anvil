"""AST boundary tests enforcing the 4-slice Vertical Slice & Deep Module invariants."""

from __future__ import annotations

import ast
import sys
from pathlib import Path

BACKEND_APP = Path(__file__).resolve().parents[1] / "backend" / "app"
STDLIB_MODULES = frozenset(sys.stdlib_module_names) | {"__future__"}
SLICE_NAMES = frozenset({"workspace", "skills", "agent", "sessions"})

FORBIDDEN_TEST_DOUBLE_NAMES = {
    "FakeChatModel",
    "MockLLM",
    "mock_responder",
    "ScriptedDeepAgentChatModel",
    "ScriptedReasoningChatModel",
}


def _extract_imports(py_file: Path) -> set[str]:
    tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
    root = BACKEND_APP.parents[1]
    rel_parts = list(py_file.relative_to(root).with_suffix("").parts)
    pkg_parts = rel_parts[:-1]
    imports: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                imports.add(alias.name)
        elif isinstance(node, ast.ImportFrom):
            base: str | None = node.module
            if node.level > 0:
                up = node.level - 1
                anchor = pkg_parts[: len(pkg_parts) - up] if up <= len(pkg_parts) else []
                base = ".".join([*anchor, node.module] if node.module else anchor)
            if base:
                imports.add(base)
                if base in {"backend.app.domains", "domains"}:
                    for alias in node.names:
                        if alias.name != "*":
                            imports.add(f"{base}.{alias.name}")
    return imports


def _top_level(module_name: str) -> str:
    return module_name.split(".", 1)[0]


def _assert_stdlib_only(py_file: Path, *, extra: frozenset[str] = frozenset()) -> None:
    assert py_file.exists(), f"Expected pure-stdlib module missing: {py_file}"
    allowed = STDLIB_MODULES | extra
    imports = _extract_imports(py_file)
    non_stdlib = sorted(m for m in imports if _top_level(m) not in allowed)
    assert not non_stdlib, f"{py_file} must import allowed modules only; found: {non_stdlib}"


def _assert_allowed_prefixes(
    py_file: Path,
    *,
    allowed_top: frozenset[str],
    allowed_exact_modules: frozenset[str] = frozenset(),
) -> None:
    assert py_file.exists(), f"Expected module missing: {py_file}"
    imports = _extract_imports(py_file)
    disallowed = sorted(
        m
        for m in imports
        if _top_level(m) not in allowed_top and m not in allowed_exact_modules
    )
    assert not disallowed, f"{py_file} imports disallowed modules: {disallowed}"


def _has_prefix(module_name: str, prefixes: tuple[str, ...]) -> bool:
    return any(module_name == prefix or module_name.startswith(f"{prefix}.") for prefix in prefixes)


def _slice_prefixes(name: str) -> tuple[str, str]:
    return (f"backend.app.domains.{name}", f"domains.{name}")


def test_exactly_four_macro_vertical_slices() -> None:
    domains_dir = BACKEND_APP / "domains"
    actual = {
        p.name
        for p in domains_dir.iterdir()
        if p.is_dir() and not p.name.startswith("__")
    }
    assert actual == SLICE_NAMES, (
        f"Expected 4 macro slices {sorted(SLICE_NAMES)}; got {sorted(actual)}"
    )
    for name in SLICE_NAMES:
        init_file = domains_dir / name / "__init__.py"
        assert init_file.exists() and init_file.read_text(encoding="utf-8").strip(), (
            f"Slice {name} must expose a non-empty Deep Module __init__.py entry point"
        )


def test_pure_stdlib_domain_modules() -> None:
    _assert_stdlib_only(BACKEND_APP / "domains" / "agent" / "sandbox" / "cjk_guard.py")
    _assert_stdlib_only(
        BACKEND_APP / "domains" / "agent" / "sandbox" / "shell_guard.py",
        extra=frozenset({"tree_sitter", "tree_sitter_bash"}),
    )
    _assert_stdlib_only(
        BACKEND_APP / "shared" / "diff_parser.py",
        extra=frozenset({"unidiff"}),
    )
    _assert_stdlib_only(BACKEND_APP / "domains" / "agent" / "artifacts" / "walkthrough_diff.py")
    _assert_stdlib_only(BACKEND_APP / "shared" / "git_cli.py")
    _assert_stdlib_only(BACKEND_APP / "shared" / "logging.py")


def test_pure_shared_modules_and_errors_purity() -> None:
    forbidden_http = ("fastapi", "starlette")
    for rel in (
        "errors.py",
        "fs.py",
        "diff_types.py",
        "diff_parser.py",
        "git_cli.py",
        "sqlite.py",
        "llm_credentials.py",
        "config.py",
        "logging.py",
    ):
        py_file = BACKEND_APP / "shared" / rel
        assert py_file.exists(), f"Expected shared module missing: {py_file}"
        bad = sorted(m for m in _extract_imports(py_file) if _has_prefix(m, forbidden_http))
        assert not bad, f"{py_file} must not import FastAPI/Starlette: {bad}"

    errors_imports = _extract_imports(BACKEND_APP / "shared" / "errors.py")
    bad_io = sorted(
        m for m in errors_imports if _has_prefix(m, ("os", "pathlib", "shutil", "uuid"))
    )
    assert not bad_io, f"shared/errors.py must be pure error models without file I/O: {bad_io}"


def test_pure_domain_entities_stdlib_and_pydantic_only() -> None:
    for slice_name in ("sessions", "skills"):
        _assert_allowed_prefixes(
            BACKEND_APP / "domains" / slice_name / "entities.py",
            allowed_top=STDLIB_MODULES | {"pydantic"},
        )
    for ent_path in (
        BACKEND_APP / "domains" / "workspace" / "entities.py",
        BACKEND_APP / "domains" / "agent" / "artifacts" / "entities.py",
    ):
        _assert_allowed_prefixes(
            ent_path,
            allowed_top=STDLIB_MODULES | {"pydantic"},
            allowed_exact_modules=frozenset({"backend.app.shared.diff_types"}),
        )


def test_workspace_slice_isolation() -> None:
    ws_dir = BACKEND_APP / "domains" / "workspace"
    forbidden = (
        *_slice_prefixes("sessions"),
        *_slice_prefixes("agent"),
        *_slice_prefixes("skills"),
        "fastapi",
        "starlette",
        "langchain",
        "langchain_core",
        "langchain_openai",
        "langgraph",
        "deepagents",
    )
    for py_file in ws_dir.rglob("*.py"):
        if py_file.name == "router.py":
            continue
        bad = sorted(m for m in _extract_imports(py_file) if _has_prefix(m, forbidden))
        assert not bad, f"{py_file} violates workspace slice isolation: {bad}"


def test_skills_slice_isolation() -> None:
    skills_dir = BACKEND_APP / "domains" / "skills"
    forbidden = (
        *_slice_prefixes("workspace"),
        *_slice_prefixes("sessions"),
        *_slice_prefixes("agent"),
        "fastapi",
        "starlette",
    )
    for py_file in skills_dir.rglob("*.py"):
        if py_file.name == "router.py":
            continue
        bad = sorted(m for m in _extract_imports(py_file) if _has_prefix(m, forbidden))
        assert not bad, f"{py_file} violates skills slice isolation: {bad}"


def test_agent_slice_middleware_and_artifacts_isolation() -> None:
    agent_dir = BACKEND_APP / "domains" / "agent"
    forbidden = (
        *_slice_prefixes("workspace"),
        *_slice_prefixes("sessions"),
        *_slice_prefixes("skills"),
        "fastapi",
        "starlette",
    )
    forbidden_artifacts_ai = (
        "langchain",
        "langchain_core",
        "langchain_openai",
        "langgraph",
        "deepagents",
    )
    for py_file in agent_dir.rglob("*.py"):
        if py_file.name != "router.py":
            bad = sorted(m for m in _extract_imports(py_file) if _has_prefix(m, forbidden))
            assert not bad, f"{py_file} violates agent slice isolation: {bad}"
        rel_parts = py_file.relative_to(agent_dir).parts
        if rel_parts[0] == "artifacts" and py_file.name != "router.py":
            bad_ai = sorted(
                m for m in _extract_imports(py_file) if _has_prefix(m, forbidden_artifacts_ai)
            )
            assert not bad_ai, f"{py_file} must not import AI framework packages: {bad_ai}"
        if "middleware" not in rel_parts:
            tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
            misplaced = [
                n.name
                for n in tree.body
                if isinstance(n, ast.ClassDef) and n.name.endswith("Middleware")
            ]
            assert not misplaced, (
                f"{py_file} defines Middleware outside domains/agent/middleware/: {misplaced}"
            )


def test_sessions_slice_isolation() -> None:
    sessions_dir = BACKEND_APP / "domains" / "sessions"
    forbidden = (
        *_slice_prefixes("skills"),
        "fastapi",
        "starlette",
        "langchain",
        "langchain_core",
        "langchain_openai",
        "langgraph",
        "deepagents",
    )
    for py_file in sessions_dir.rglob("*.py"):
        if py_file.name == "router.py":
            continue
        bad = sorted(m for m in _extract_imports(py_file) if _has_prefix(m, forbidden))
        assert not bad, f"{py_file} violates sessions slice isolation: {bad}"


def test_cross_slice_imports_use_entry_points_only() -> None:
    """Any caller outside a slice MUST import its __init__.py entry point, never deep submodules."""
    domains_dir = BACKEND_APP / "domains"
    violations: list[str] = []
    for py_file in sorted(BACKEND_APP.rglob("*.py")):
        if "__pycache__" in py_file.parts:
            continue
        current_slice: str | None = None
        if domains_dir in py_file.parents:
            rel = py_file.relative_to(domains_dir).parts
            if len(rel) >= 2:
                current_slice = rel[0]
        for imp in _extract_imports(py_file):
            if not imp.startswith("backend.app.domains."):
                continue
            parts = imp.split(".")
            # backend.app.domains.<slice> -> len == 4 (entry point OK)
            # backend.app.domains.<slice>.<sub> -> len > 4 (deep import!)
            if len(parts) > 4:
                target_slice = parts[3]
                if target_slice != current_slice:
                    violations.append(
                        f"{py_file.relative_to(BACKEND_APP.parents[1])} deep-imports '{imp}'; "
                        f"use 'backend.app.domains.{target_slice}' entry point"
                    )
    assert not violations, "Cross-slice deep imports detected:\n" + "\n".join(violations)


def test_routers_are_thin_encapsulated_http_adapters() -> None:
    domains_dir = BACKEND_APP / "domains"
    forbidden_imports = ("sqlite3", "aiosqlite", "deepagents", "langgraph", "subprocess")
    forbidden_internal_attrs = frozenset({"repo", "memory_store", "registry"})
    for py_file in domains_dir.rglob("router.py"):
        bad = sorted(m for m in _extract_imports(py_file) if _has_prefix(m, forbidden_imports))
        assert not bad, f"{py_file} must be a thin HTTP adapter; forbidden imports: {bad}"
        src = py_file.read_text(encoding="utf-8")
        assert "/trace-report" not in src, f"Dead endpoint /trace-report resurfaced in {py_file}"
        tree = ast.parse(src, filename=str(py_file))
        leaks = sorted({
            node.attr
            for node in ast.walk(tree)
            if isinstance(node, ast.Attribute) and node.attr in forbidden_internal_attrs
        })
        assert not leaks, f"{py_file} bypasses service/store encapsulation via .{leaks}"


def test_no_test_doubles_inside_backend_app() -> None:
    if not BACKEND_APP.exists():
        return
    for py_file in BACKEND_APP.rglob("*.py"):
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        defined = {
            node.name
            for node in ast.walk(tree)
            if isinstance(node, ast.ClassDef | ast.FunctionDef | ast.AsyncFunctionDef)
        }
        overlap = sorted(defined & FORBIDDEN_TEST_DOUBLE_NAMES)
        assert not overlap, f"{py_file} defines forbidden test double(s): {overlap}"
