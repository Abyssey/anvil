# AGENTS.md — Anvil Coding Agent (`deepagents` + Vertical Slices + Bulletproof React v2 + Astryx)

> Active repository root: `/home/abyss/projects/coding_agent` (branch: `main`)

## 1. Environment & Primary Commands (WSL2 Ubuntu)

- **Python Virtualenv**: `.venv` (Python 3.12, `deepagents 0.7.41`, `fastapi 0.165.0`, `langgraph 1.2.24`, `langchain-openai 1.8.5`, `langgraph-checkpoint-sqlite`).
- **WSL Linux Node PATH**: Default non-interactive shells omit `~/.local/bin`, causing `npm`/`npx`/`astryx` to hit Windows shims. Always export:
  ```bash
  export PATH="$HOME/.local/bin:$PATH"
  ```
- **Core Verification Commands**:
  ```bash
  # Backend unit, integration & Vertical Slice AST boundary suite (100% offline deterministic)
  .venv/bin/pytest -q

  # Backend lint
  .venv/bin/ruff check backend tests

  # Frontend typecheck, tests, production build & Astryx/Impeccable audits
  export PATH="$HOME/.local/bin:$PATH" && cd frontend && npm run typecheck && npm test -- --run --maxWorkers=2 && npm run build && npx astryx doctor --built .
  /home/abyss/.gemini/config/skills/impeccable/scripts/impeccable detect --json --changed

  # Run unified FastAPI server (serves API + built frontend via app.frontend())
  .venv/bin/fastapi run backend/app/main.py --port 8000
  ```

## 2. Non-Negotiable Vertical Slice & Deep Module AST Boundaries (`tests/test_architecture_boundaries.py`)

Four Backend Macro Vertical Slices (`workspace`, `skills`, `agent`, `sessions`) plus `shared` — see `GLOSSARY.md` for Ubiquitous Language:

1. **Four Slices + Deep Module `__init__.py` Entry Points**:
   - Top-level directories under `backend/app/domains/` MUST be strictly `{workspace, skills, agent, sessions}`.
   - Every slice exposes its public facade in `backend/app/domains/<slice>/__init__.py`.
   - **Zero Cross-Slice Deep Imports**: Any module outside a slice (including `main.py`, `shared/dependencies.py`, and sibling slices such as `sessions/`) MUST import `backend.app.domains.<slice>` ONLY, never `backend.app.domains.<slice>.<submodule>`.
2. **Pure Stdlib / Focused-Parser Modules**:
   - `backend/app/domains/agent/sandbox/cjk_guard.py`, `backend/app/domains/agent/artifacts/walkthrough_diff.py`, `backend/app/shared/git_cli.py`, and `backend/app/shared/logging.py`: **Python stdlib ONLY**.
   - `backend/app/domains/agent/sandbox/shell_guard.py`: **Python stdlib + `tree_sitter`/`tree_sitter_bash` ONLY**.
   - `backend/app/shared/diff_parser.py`: **Python stdlib + `unidiff` ONLY**.
3. **Pure Entity Schemas**: `backend/app/domains/{sessions,skills}/entities.py` (**Python stdlib + `pydantic` ONLY**); `backend/app/domains/workspace/entities.py` and `backend/app/domains/agent/artifacts/entities.py` (**Python stdlib + `pydantic` + `backend.app.shared.diff_types` ONLY**).
4. **Pure Shared Infrastructure**: `backend/app/shared/{errors,fs,diff_types,diff_parser,git_cli,sqlite,llm_credentials,config,logging}.py` MUST have ZERO `fastapi`/`starlette` imports (keep HTTP adapters strictly in `shared/http.py`), and `shared/errors.py` MUST NOT perform file I/O.
5. **Unidirectional Slice Isolation**:
   - `workspace` *(projects + filesystem + git diff + worktrees)* (non-router): ZERO sibling slices (`sessions`, `agent`, `skills`), ZERO `fastapi`/`starlette`, ZERO `langchain*`/`langgraph`/`deepagents`.
   - `skills` (non-router): ZERO sibling slices (`workspace`, `sessions`, `agent`), ZERO `fastapi`/`starlette`; built-in skills live strictly under `backend/app/domains/skills/builtin/<name>/SKILL.md`.
   - `agent` *(runtime + `sandbox/` + `middleware/` + `artifacts/`)* (non-router): ZERO sibling slices (`workspace`, `sessions`, `skills`), ZERO `fastapi`/`starlette`; `domains/agent/artifacts/` (non-router) additionally forbids `langchain*`/`langgraph`/`deepagents`; every `*Middleware` class MUST live inside `domains/agent/middleware/`.
   - `sessions` (non-router): ZERO imports from `domains.skills`, `fastapi`/`starlette`, or `langchain*`/`langgraph`/`deepagents`; imports `domains.workspace` and `domains.agent` through their `__init__.py` entry points only.
6. **Thin Encapsulated Routers**: `backend/app/domains/**/router.py` are thin HTTP adapters ONLY — ZERO direct `sqlite3`, `aiosqlite`, `deepagents`, `langgraph`, or `subprocess` imports, and ZERO direct internal store/repo access (`.repo`, `.memory_store`, `.registry`). Endpoint ownership follows contexts (`/api/projects/*`, `/api/workspace/*`, `/api/sessions/*`, `/api/sessions/{id}/artifacts/*`, `/api/agent/*`, `/api/skills/*`; legacy `/api/workspace/trace-report` stays deleted).
7. **Zero Production Fakes**: ZERO test doubles or mock LLMs anywhere inside `backend/app/` (keep fakes strictly under `tests/fakes/`).

## 3. Coding & Runtime Conventions (FastAPI 0.165 + LangGraph)

- **Async-only I/O** on the backend; pass **both** `http_client=httpx.Client(trust_env=False)` and `http_async_client=httpx.AsyncClient(trust_env=False)` plus `max_retries=0` on `ReasoningChatOpenAI`.
- **Strong typing**: Avoid `Any`/`any`; use `Protocol`, `Union`, generics, or `object`/`unknown` with narrowing.
- **State-owning methods, parameter objects & clean naming**: Attach behavior to domain owners (`ProjectRepository`, `ProjectMemoryStore`, `ProjectService`, `WorkspaceInspector`, `GitWorktreeStore`, `SQLiteSessionRepository`, `SessionService`, `SessionWorktreeLifecycle`, `SessionStreamOrchestrator`, `DeepAgentHarness`, `AgentGraphCache`, `ArtifactStore`, `SkillStore`, `TurnCheckpointStore`, `ShellGuard`, `PromptInspector`). Bundle multi-argument workflows into typed parameter objects (`AgentRunRequest`, `AgentResumeRequest`, `WorktreeCleanupTarget`, `SkillUploadRequest`, `WorkspaceScanBaseline`, `TurnFlushSnapshot`) and avoid boolean control-flag parameters or vague `Helper`/`Util`/`Manager` names.
- **Never swallow exceptions**: Re-raise `(GraphBubbleUp, NodeCancelledError, asyncio.CancelledError)` inside tool wrappers so LangGraph `interrupt()` and stream cancellation work cleanly; convert recoverable tool errors into structured `ToolMessage`s.
- **Terminal `after_agent` rule**: Agent `after_agent` / `aafter_agent` hooks MUST return `None` (never `{"jump_to": "end"}`) to avoid `GraphRecursionError`.
- **DeepAgents Sandbox Permission rule**: Pass `permissions=None` to `create_deep_agent` whenever using a `SandboxBackendProtocol` backend (`LocalShellBackend`), enforcing rules via `ShellGuard` + middleware; reserve `FilesystemPermission` for read-only `Ask` mode (`FilesystemBackend`).
- **Agent Tool-Space & Verification Invariants**:
  - Prefer progressive-disclosure `SKILL.md` (`domains/skills/builtin/`) over adding specialized tools; keep the core tool count lean.
  - Enforce *"Changes can't modify their own checks"*: writes/deletes to `ShellGuard.is_verifier_rule_path` (`AGENTS.md`, `CLAUDE.md`, `REVIEW.md`, `.github/workflows/*`, `.claude/hooks/*`, `test_architecture_boundaries.py`, `architectureBoundaries.test.ts`) MUST require explicit HITL approval.
  - Read `ToolMessage.artifact["exit_code"]` (with `[Command failed with exit code N]` fallback) when inspecting `deepagents` `execute` results.
  - Session Revert MUST synchronize all 3 layers: `TurnCheckpointStore` reverse-chronological file restoration, SQLite message truncation (`metadata_json` backwards-compatible), and `DeepAgentHarness.reset_thread` + `prior_messages` re-hydration.
- **Brand-Decoupled Naming**: Keep the product brand name (`APP_NAME = "Anvil"`) isolated strictly to presentation/persona constants (`backend/app/shared/config.py`, `frontend/src/shared/constants.ts`, `frontend/index.html`). **NEVER** prefix internal storage paths (`.data/sessions.db`), provenance files (`.skill-meta.json`), env vars (`DATA_DIR`, `SQLITE_JOURNAL_MODE`, `LOG_LEVEL`, `LOG_FORMAT`), `ContextVar`s, middleware constants, `localStorage` keys (`llm.settings.v1`, `ui.color_mode`, `layout.*.width`), or Astryx themes (`themes/workbench`) with a product brand name.
- **Web UI-Only LLM Credentials Security**: Read `X-LLM-Base-Url`, `X-LLM-Model`, `X-LLM-Api-Key`, `X-LLM-Enable-Thinking` per request into `LLMCredentials`. **NEVER** log plaintext keys, store them in SQLite/checkpoints/LRU keys (SHA-256 prefix only), or return them in HTTP/SSE responses. Missing credentials fail fast with HTTP `428 LLM_SETTINGS_REQUIRED`. Route all backend logs through `shared/logging.py` (`SecretRedactionFilter`).

## 4. Frontend 5-Slice Bulletproof React v2 & Astryx-First Stack (`architectureBoundaries.test.ts`)

1. **Five Macro Vertical Feature Slices (`shared` -> `features` -> `app`)**:
   - Slices under `frontend/src/features/`: `workspace` *(projects + file explorer + diff)*, `skills`, `agent` *(LLM settings + workflow artifacts)*, `sessions`, and `trail` *(AgentTrail DAG + timeline + inspector)*, using the `@/*` path alias (`src/shared/*`, `src/features/*`, `src/app/*`).
   - Downward imports & strict acyclic DAG: `src/shared/` MUST NOT import from `features/` or `app/`; `src/features/*` MUST NOT import from `app/`; `workspace`, `skills`, and `agent` have zero sibling-slice dependencies; `sessions` may import only `@/features/agent`; `trail` may import only `@/features/{agent,sessions,workspace}`. Cross-feature imports MUST use the slice's root entry point (`@/features/<name>`), never deep internal imports. Zero circular module imports anywhere.
   - Keep non-test `.ts`/`.tsx` modules under **400 LOC** and split state into fine-grained Zustand v5 stores (`useProjectsStore`, `useWorkspaceStore`, `useSessionsStore`, `useAgentStore`, `useArtifactsStore`, `useTrailStore`, `useSkillsStore`, `useWorkbenchUiStore` at `src/app/workbenchUiStore.ts`) plus pure orchestration (`src/app/orchestration/{queueActions,sessionLifecycle,streamCoordinator,workbenchActions}.ts`).
   - All slice boundaries, cycle detection, entry-point rules, module size caps (`< 400` LOC), banned legacy endpoints, and TSX Astryx-only UI purity are enforced automatically by `frontend/src/__tests__/architectureBoundaries.test.ts`.
2. **`astryx` (Highest UI Rule)**: Start every view from Astryx CLI templates (`shell-side-nav`, `ai-chat`, `settings-dialog`, `documentation-technical`, `file-explorer`). Strict CSS import order: `reset.css` -> `astryx.css` -> relative theme import inside `<Theme>`. **Zero raw `<div>`/`<span>`/`<svg>`, zero custom `.css` imports, zero `style={{}}`/`className=`, zero hardcoded `#hex`/`px`.**
   - **Native Primitives First**: Run `npx astryx search "<query>"` and `npx astryx component <Name> --props` before coding UI. Reuse `<Kbd>`, `<IconButton>`, `useHotkeys`, `<AlertDialog>` (noting `onAction` does not auto-close), `<Drawer>`, `<MoreMenu>`, and `<CodeBlock endContent={...}>` instead of custom implementations.
   - **Theme-Driven Density & Component Sizing**: Tune code-block padding/font-size, card surfaces, and input spacing in `frontend/themes/workbench/workbench.theme.ts` (`npx astryx experimental theme compile themes/workbench/workbench.theme.ts`), never per-page overrides. Wrap leading icons or trailing action buttons beside growing inputs/text in `<StackItem size="static">` (and wrap growing inputs in `<StackItem size="fill">` with `<TextInput width="100%">` so inputs fill the row and sibling buttons never crush into `"Ins..."`), prefer `IconButton` for self-evident compact row actions, use monochrome `<Kbd>` instead of solid semantic `<Badge variant="info">` for keycaps/indices, and prefer minimal chrome labels without redundant subtitles or hardcoded model names.
3. **`vercel-composition-patterns`**: Explicit props (grouped into cohesive domain objects rather than 15+ flat props or boolean flags) + targeted Zustand selectors; zero monolithic context re-renders. Keep raw SSE/message arrays immutable and derive grouped UI views (`ExplorationGroup`, timers, revert summaries, AgentTrail DAG) via pure helpers (`streamReducer.ts`, `toolActivityFormat.ts`, `toolCallGrouping.ts`, `trail/trace/*`).
4. **`modern-web-guidance` & `impeccable`**: Query `npx -y modern-web-guidance@latest` before web API changes (delete temporary `/tmp/mwg-guide-*.md` before committing); verify every UI diff with `impeccable detect --json --changed` (`[]`), `npx astryx doctor --built .` (`0 warn, 0 fail`), and the `ui-verify` skill.
