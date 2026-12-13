# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Solo and small-team software developers working in Korean and English against local Git repositories (Linux / WSL2) who want a transparent, controllable AI coding workbench connected to their own OpenAI-compatible LLM endpoints.

## Product Purpose

Anvil provides a local-first web workbench for exploring, planning, editing, verifying, and safely rolling back changes across local Git repositories. Success means a developer can delegate multi-step codebase tasks to any OpenAI-compatible model while retaining full visibility into tool execution, safe approval boundaries, and deterministic recovery when an edit goes wrong.

## Positioning

Unlike opaque hosted coding IDEs or cloud-locked agent wrappers, Anvil runs locally against the developer's repository with zero server-side API key storage (BYO OpenAI-compatible endpoint passed only via per-request `X-LLM-*` headers), deterministic 3-layer turn revert (SHA-256 file snapshots + SQLite message truncation + LangGraph thread re-hydration), Git worktree isolation with zero-touch merge preview, and step-level execution observability (`AgentTrail`).

## Operating Context

- Single-process local deployment: FastAPI backend (`backend/app/main.py`) serving both `/api/*` and the built React 19 frontend (`frontend/dist`), backed by SQLite (`.data/sessions.db`, configurable `DATA_DIR` and `SQLITE_JOURNAL_MODE`).
- Daily workflows span desktop monitors (primary coding workbench with resizable side drawers for `Files`, `Diff`, `Artifacts`, and localhost `Preview`) and mobile/narrow viewports for quick session monitoring and approvals.
- Bilingual Korean + English technical sessions mixing prose, file paths, terminal logs, diffs, and code fences.

## Capabilities and Constraints

- **Execution & Safety**: Permission-gated execution (`Ask before edits` / `Full auto` with confirmation), slash-command planning (`/plan`), HITL approvals for destructive shell commands, write-capable MCP tools, and verifier-rule files (`AGENTS.md`, architecture boundary tests, CI workflows), plus Three-Strike verification loop guards.
- **Workspace & Isolation**: Multi-project sidebar grouping, Git worktree creation and zero-touch conflict preview / squash merge, `@` file mentions, `Cmd/Ctrl+K` command palette search, and localhost-only sandboxed live web preview (`Preview` drawer).
- **Extensibility**: Built-in, GitHub URL, offline archive, and `skills.sh` skill management with per-project toggles; global and project-scoped MCP server integration (`stdio`, Streamable HTTP, SSE) with secret masking; optional `ui-improve` web UI lint sidecar.
- **Architecture Constraints**: Backend 4 vertical slices (`workspace`, `skills`, `agent`, `sessions`) and frontend 5 vertical slices (`workspace`, `skills`, `agent`, `sessions`, `trail`) enforced by automated AST boundary tests; zero production fakes; Astryx-only UI component purity (`built-astryx-purity` with zero raw HTML elements/custom CSS in TSX).
- **Credentials & Storage**: Plaintext LLM API keys stay strictly in browser `localStorage` and request headers; never persisted to SQLite, checkpoints, or logs.

## Brand Commitments

- **Brand-Decoupled Architecture**: The product name (`Anvil`) is strictly isolated to presentation constants (`backend/app/shared/config.py`, `frontend/src/shared/constants.ts`, `frontend/index.html`). Internal storage paths, env vars, `localStorage` keys, and theme slugs (`workbench`) must never carry brand prefixes.

## Evidence on Hand

- Live application codebase, automated test suites (`pytest`, `vitest`, `astryx doctor`), architecture specifications (`AGENTS.md`, `GLOSSARY.md`, `README.md`, `docs/`), and deterministic offline mock LLM fixtures (`tests/fakes/`).
- No external customer testimonials, pricing tiers, or cloud SaaS deployment claims exist and must not be fabricated.

## Product Principles

1. **Progressive Disclosure First**: Keep the primary composer and top chrome calm and minimal; reveal power workflows (planning, skills, command search, trace inspection, preview, settings) on demand via slash commands, `Cmd/Ctrl+K`, and drawers.
2. **Design-System Purity Over One-Off Overrides**: Express UI structure through Astryx native primitives and theme-layer tokens rather than ad-hoc per-component styling.
3. **Verifiable & Reversible Execution**: Every workspace mutation must remain inspectable (`Diff`, `Artifacts`, `AgentTrail`) and cleanly reversible without hidden state drift.
4. **Local-First Credential & Brand Hygiene**: Keep secrets ephemeral in the browser and keep internal architecture brand-agnostic.

## Accessibility & Inclusion

- Bilingual Korean and English legibility with WCAG AA contrast across light and dark modes, full keyboard navigation (`Cmd/Ctrl+K`, composer shortcuts, accessible dialogs/drawers), and zoom/mobile responsiveness without horizontal overflow.
