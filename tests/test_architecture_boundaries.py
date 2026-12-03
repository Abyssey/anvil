"""AST boundary tests enforcing the 6-domain Modular Monolith & encapsulation invariants."""

from __future__ import annotations

import ast
import sys
from pathlib import Path

BACKEND_APP = Path(__file__).resolve().parents[1] / "backend" / "app"
STDLIB_MODULES = frozenset(sys.stdlib_module_names) | {"__future__"}

FORBIDDEN_TEST_DOUBLE_NAMES = {
    "FakeChatModel",
    "MockLLM",
    "mock_responder",
    "ScriptedDeepAgentChatModel",
    "ScriptedReasoningChatModel",
}


def _extract_imports(py_file: Path) -> set[str]:
    tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
    imports: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                imports.add(alias.name)
        elif isinstance(node, ast.ImportFrom) and node.module is not None:
            imports.add(node.module)
    return imports


def _top_level(module_name: str) -> str:
    return module_name.split(".", 1)[0]


def _assert_stdlib_only(py_file: Path, *, extra: frozenset[str] = frozenset()) -> None:
    if not py_file.exists():
        return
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
    imports = _extract_imports(py_file)
    disallowed = sorted(
        m
        for m in imports
        if _top_level(m) not in allowed_top and m not in allowed_exact_modules
    )
    assert not disallowed, f"{py_file} imports disallowed modules: {disallowed}"


def _has_prefix(module_name: str, prefixes: tuple[str, ...]) -> bool:
    return any(module_name == prefix or module_name.startswith(f"{prefix}.") for prefix in prefixes)


def _domain_prefixes(name: str) -> tuple[str, str]:
    return (f"backend.app.domains.{name}", f"domains.{name}")


def test_pure_stdlib_domain_modules() -> None:
    _assert_stdlib_only(BACKEND_APP / "domains" / "agent" / "cjk_guard.py")
    _assert_stdlib_only(
        BACKEND_APP / "domains" / "agent" / "shell_guard.py",
        extra=frozenset({"tree_sitter", "tree_sitter_bash"}),
    )
    _assert_stdlib_only(
        BACKEND_APP / "shared" / "diff_parser.py",
        extra=frozenset({"unidiff"}),
    )
    _assert_stdlib_only(BACKEND_APP / "domains" / "artifacts" / "walkthrough_diff.py")
    _assert_stdlib_only(BACKEND_APP / "shared" / "logging.py")


def test_pure_shared_modules_and_errors_purity() -> None:
    forbidden_http = ("fastapi", "starlette")
    for rel in (
        "errors.py",
        "fs.py",
        "diff_types.py",
        "diff_parser.py",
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
    for dom in ("projects", "sessions", "skills"):
        _assert_allowed_prefixes(
            BACKEND_APP / "domains" / dom / "entities.py",
            allowed_top=STDLIB_MODULES | {"pydantic"},
        )
    for dom in ("workspace", "artifacts"):
        _assert_allowed_prefixes(
            BACKEND_APP / "domains" / dom / "entities.py",
            allowed_top=STDLIB_MODULES | {"pydantic"},
            allowed_exact_modules=frozenset({"backend.app.shared.diff_types"}),
        )


def test_projects_domain_isolation() -> None:
    projects_dir = BACKEND_APP / "domains" / "projects"
    forbidden = (
        *_domain_prefixes("sessions"),
        *_domain_prefixes("workspace"),
        *_domain_prefixes("agent"),
        *_domain_prefixes("artifacts"),
        *_domain_prefixes("skills"),
        "fastapi",
        "starlette",
    )
    for py_file in projects_dir.rglob("*.py"):
        if py_file.name == "router.py":
            continue
        bad = sorted(m for m in _extract_imports(py_file) if _has_prefix(m, forbidden))
        assert not bad, f"{py_file} violates projects domain isolation: {bad}"


def test_workspace_domain_isolation() -> None:
    ws_dir = BACKEND_APP / "domains" / "workspace"
    forbidden = (
        *_domain_prefixes("projects"),
        *_domain_prefixes("sessions"),
        *_domain_prefixes("agent"),
        *_domain_prefixes("artifacts"),
        *_domain_prefixes("skills"),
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
        assert not bad, f"{py_file} violates workspace domain isolation: {bad}"


def test_agent_middleware_and_domain_isolation() -> None:
    agent_dir = BACKEND_APP / "domains" / "agent"
    forbidden = (
        *_domain_prefixes("projects"),
        *_domain_prefixes("sessions"),
        "fastapi",
        "starlette",
    )
    for py_file in agent_dir.rglob("*.py"):
        if py_file.name != "router.py":
            bad = sorted(m for m in _extract_imports(py_file) if _has_prefix(m, forbidden))
            assert not bad, f"{py_file} violates agent domain isolation: {bad}"
        # Middleware placement invariant: every *Middleware class must live inside middleware/
        if "middleware" not in py_file.relative_to(agent_dir).parts:
            tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
            misplaced = [
                n.name
                for n in tree.body
                if isinstance(n, ast.ClassDef) and n.name.endswith("Middleware")
            ]
            assert not misplaced, (
                f"{py_file} defines Middleware outside domains/agent/middleware/: {misplaced}"
            )


def test_artifacts_domain_isolation() -> None:
    artifacts_dir = BACKEND_APP / "domains" / "artifacts"
    forbidden = (
        *_domain_prefixes("projects"),
        *_domain_prefixes("sessions"),
        *_domain_prefixes("workspace"),
        *_domain_prefixes("agent"),
        *_domain_prefixes("skills"),
        "fastapi",
        "starlette",
        "langchain",
        "langchain_core",
        "langchain_openai",
        "langgraph",
        "deepagents",
    )
    for py_file in artifacts_dir.rglob("*.py"):
        if py_file.name == "router.py":
            continue
        bad = sorted(m for m in _extract_imports(py_file) if _has_prefix(m, forbidden))
        assert not bad, f"{py_file} violates artifacts domain isolation: {bad}"


def test_skills_domain_isolation() -> None:
    skills_dir = BACKEND_APP / "domains" / "skills"
    forbidden = (
        *_domain_prefixes("projects"),
        *_domain_prefixes("sessions"),
        *_domain_prefixes("workspace"),
        *_domain_prefixes("agent"),
        *_domain_prefixes("artifacts"),
        "fastapi",
        "starlette",
    )
    for py_file in skills_dir.rglob("*.py"):
        if py_file.name == "router.py":
            continue
        bad = sorted(m for m in _extract_imports(py_file) if _has_prefix(m, forbidden))
        assert not bad, f"{py_file} violates skills domain isolation: {bad}"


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
