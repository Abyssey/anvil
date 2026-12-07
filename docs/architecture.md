# 시스템 아키텍처

로컬 파일시스템과 셸 위에서 동작하는 코딩 에이전트 **Anvil**의 **4개 백엔드 수직 슬라이스(Vertical Slices + Deep Module `__init__.py` 진입점)**, **5개 프론트엔드 수직 슬라이스(Bulletproof React v2 + 무순환 DAG)**, 에이전트 파이프라인, 컨텍스트 압축 및 Astryx UI 구조를 코드 기준으로 정리한 레퍼런스 문서입니다.

> Tool Calling 루프부터 5단계 Context 압축 전략·Subagent·Interrupt·Revert까지의 상세 원리는 **[코딩 에이전트 구현 Review (`docs/coding-agent-study.md`)](coding-agent-study.md)**를, 도메인 용어는 **[GLOSSARY.md](../GLOSSARY.md)**를 참고하세요.

---

## 1. 디렉터리 구조 및 4개 백엔드 수직 슬라이스 (Deep Modules)

도메인 간 순환 참조와 깊은 내부 참조(deep-import)를 차단하기 위해 백엔드를 **4개의 응집된 수직 슬라이스(`workspace`, `skills`, `agent`, `sessions`)**와 공통 계층(`shared`)으로 구성하고, `tests/test_architecture_boundaries.py`에서 Python `ast` 모듈로 모든 `.py` 파일의 `import` 규칙, `__init__.py` 진입점 준수, 캡슐화를 정적으로 검증합니다.

```text
backend/app/
├── main.py                        # FastAPI 앱 진입점 · 4개 슬라이스 __init__.py 진입점만 참조 · lifespan · SPA 서빙
├── shared/                        # config · errors · fs · diff_types · diff_parser · git_cli · llm_credentials · sqlite · logging · http · dependencies
└── domains/
    ├── workspace/                 # __init__.py 진입점 · 프로젝트 등록/이름변경/고정/삭제/ProjectMemoryStore · WorkspaceInspector(트리, git grep 검색, 프리뷰, CRUD, Git diff, 다운로드) · GitWorktreeStore(무접촉 충돌 미리보기·Squash/Merge) · router(/api/projects, /api/workspace)
    ├── skills/                    # __init__.py 진입점 · 내장(builtin/*) · 전역(.data/skills/) · 워크스페이스 SkillStore(SkillUploadRequest), archive_extractor(GitHub URL 검사/일괄 설치), upload_parser, frontmatter, SkillsShClient
    ├── agent/                     # __init__.py 진입점 · DeepAgentHarness(AgentRunRequest/AgentResumeRequest), AgentGraphCache, ModelFactory, compaction, ask_user_tool, subagents, prompt_inspector
    │   ├── mcp/                   # entities · store(Global/Project MCP 설정 및 마스킹) · runtime(FastMCP + langchain.mcp Adapter)
    │   ├── sandbox/               # sandbox_mounts, skill_mount, shell_guard, file_read_state, workspace_lease, workspace_search, checkpoints(WorkspaceScanBaseline), git_evidence, repo_map, cjk_guard
    │   ├── artifacts/             # ArtifactStore(implementation_plan · task · walkthrough · 버전 스냅샷), walkthrough_diff, router(/api/sessions/{id}/artifacts)
    │   └── middleware/            # 12개 파일 / 13종 커스텀 에이전트 미들웨어 파이프라인 (incl. mcp_approval, read_only_guard)
    └── sessions/                  # __init__.py 진입점 · SessionService(is_pinned · rename), SessionWorktreeLifecycle(WorktreeCleanupTarget), SQLiteSessionRepository, SessionStreamOrchestrator(TurnFlushSnapshot), /compact·/revert·/steer·/worktree/merge
```

```mermaid
flowchart TD
  UI["Web Client (React 19 + Zustand v5 + Astryx)\nREST · SSE · X-LLM-* + X-LLM-Context-Window"] --> HTTP["Thin FastAPI Routers + shared/http.py"]
  HTTP --> WS["workspace (__init__.py)\nProjectService · ProjectMemoryStore · WorkspaceInspector · GitWorktreeStore"]
  HTTP --> SKILLS["skills (__init__.py)\nSkillStore · archive_extractor(GitHub) · upload_parser · SkillsShClient"]
  HTTP --> AGENT["agent (__init__.py)\nDeepAgentHarness · AgentGraphCache · mcp/ · sandbox/ · middleware/ · artifacts/"]
  HTTP --> SESS["sessions (__init__.py)\nSessionService · SessionWorktreeLifecycle · SQLiteSessionRepository · StreamOrchestrator"]
  SESS --> WS
  SESS --> AGENT
  WS & SKILLS & AGENT & SESS --> SHARED["shared (zero FastAPI imports except shared/http.py; incl. git_cli)"]
```

### 아키텍처 경계 불변 규칙 (`tests/test_architecture_boundaries.py`)

- **4개 수직 슬라이스 & Deep Module 진입점 강제**: `backend/app/domains/` 직하위는 정확히 `{workspace, skills, agent, sessions}` 4개만 허용하며, 슬라이스 외부의 모든 모듈(`main.py`, `shared/dependencies.py`, `sessions/` 등)은 타 슬라이스의 `__init__.py` 진입점(`backend.app.domains.<slice>`)만 `import`할 수 있습니다(하위 모듈 deep-import 금지).
- **순수 stdlib / 단일 파서 모듈**: `domains/agent/sandbox/cjk_guard.py`, `domains/agent/artifacts/walkthrough_diff.py`, `shared/git_cli.py`, `shared/logging.py`는 Python 표준 라이브러리만 허용합니다. `domains/agent/sandbox/shell_guard.py`는 stdlib + `tree_sitter`/`tree_sitter_bash`, `shared/diff_parser.py`는 stdlib + `unidiff`만 허용합니다.
- **순수 엔티티 (`entities.py`)**: `sessions`, `skills`의 `entities.py`는 stdlib + `pydantic`만, `workspace/entities.py`와 `agent/artifacts/entities.py`는 stdlib + `pydantic` + `shared.diff_types`만 허용합니다.
- **단방향 슬라이스 격리**:
  - `workspace`, `skills`, `agent`의 비라우터 모듈은 형제 슬라이스 및 `fastapi`/`starlette`를 참조하지 않습니다(`workspace`와 `agent/artifacts/`는 추가로 `langchain*`/`langgraph`/`deepagents`도 금지하며, 모든 `*Middleware` 클래스는 `domains/agent/middleware/` 아래에만 위치합니다).
  - `domains/sessions/*`(단 `router.py` 제외)는 `domains.skills`, `fastapi`/`starlette`, `langchain*`/`langgraph`/`deepagents`를 참조하지 않습니다.
- **Thin Encapsulated Routers & Zero Production Fakes**: 모든 `router.py`에서 `sqlite3`, `aiosqlite`, `deepagents`, `langgraph`, `subprocess` 직접 `import` 및 `.repo` / `.memory_store` / `.registry` 내부 속성 직접 접근을 금지하며, `backend/app/` 내부에 테스트 더블이나 Mock LLM을 절대 두지 않습니다(`tests/fakes/` 전용).

---

## 2. 에이전트 하네스 · Virtual FS · Subagent · 컨텍스트 압축

단일 서버 프로세스에서 여러 프로젝트와 세션이 동시에 실행되더라도 상태가 섞이지 않도록 **`AgentGraphCache`(`graph_cache.py`)가 컴파일된 LangGraph 인스턴스를 `(설정 지문 + 유효 context_window, 실행 모드)` 키로 LRU 캐시에서 재사용**하고, 실행 경로·권한 객체(`RunCatalog`)는 비동기 요청별 `ContextVar`(`RunContext`)로 격리합니다. `DeepAgentHarness.stream_run`과 `stream_resume`은 불변 파라미터 객체(`AgentRunRequest`, `AgentResumeRequest`)를 받아 스트림을 실행합니다.

- **커넥션 풀 공유 & `profile` 주입 (`model_adapter.py`)**: `ModelFactory`는 단일 `httpx.Client` / `httpx.AsyncClient`(`trust_env=False`, `max_retries=0`) 풀을 공유하고 종료 시 `aclose()`로 해제합니다. `build(creds)`는 `ReasoningChatOpenAI`에 **`profile={"max_input_tokens": creds.effective_context_window}`**를 전달해 `deepagents`의 85% 자동 요약/인자 절삭 임계치가 모델 한도에 맞춰 자동 활성화되도록 합니다.
- **조건부 이력 시딩 & 압축 슬라이스 (`sessions/service.py`)**: 이미 LangGraph 스레드 체크포인트가 있는 세션은 매 턴 DB를 재조회하지 않으며, 신규 스레드·`Revert`·`/compact`로 체크포인트가 초기화된 스레드에만 `_active_context_messages()`(가장 마지막 `compaction` 요약 메시지 이후 구간)를 `prior_messages`로 주입합니다.
- **수동 요약 압축 (`agent/compaction.py` · `POST /api/sessions/{id}/compact`)**: 사용자가 `/compact [focus]` 또는 컨텍스트 미터의 `Compact` 버튼을 실행하면 활성 대화 이력을 구조화된 4개 섹션 한국어 요약(`세션 목표`, `핵심 결정`, `수정된 파일/산출물`, `검증/다음 단계`)으로 압축하고, `CompactionMetadata`를 `metadata_json`에 영속화한 뒤 `DeepAgentHarness.reset_thread()`로 LangGraph 체크포인트를 깨끗이 초기화합니다.

### Virtual Filesystem 마운트 구조 (`agent/sandbox/sandbox_mounts.py`)

| 가상 경로 | 실제 연결 대상 | 실행 모드별 권한 |
| :--- | :--- | :--- |
| `/` (기본 워크스페이스) | 선택한 로컬 Git 저장소 / 폴더 (`Active Workspace Path`) | `Ask`: 읽기 전용(`VirtualWorkspaceRouter`) / `Plan`·`Auto`: `GuardedLocalShellSandbox` |
| `/artifacts/` | `{DATA_DIR}/artifacts/{session_id}/` | 세션 격리 워크플로 문서 3종(`implementation_plan.md`, `task.md`, `walkthrough.md`) 전용 (`VirtualWorkspaceRouter._prep_write`는 DeepAgents 내부 오프로드 `large_tool_results/`·`conversation_history/`·`blobs/`만 추가 허용; `ArtifactStore`가 `versions/implementation_plan/v{N}.md` 및 턴별 Walkthrough 누적 관리) |
| `/memories/project/` | `{DATA_DIR}/memories/projects/{project_id}/` | 프로젝트 장기 기억(`AGENTS.md`) 및 프로젝트별 스킬 토글(`skill-settings.json`), `Ask` 및 승인 전 `Plan`은 읽기 전용 |
| `/skills/` | `builtin/` + `{DATA_DIR}/skills/` + 워크스페이스 `.agents/skills/` | 읽기 전용 가상 병합(`ReadOnlySkillMount`), `RunCatalog.disabled_skills`에 포함된 비활성 스킬 자동 제외 |

### 코어 도구 · 고속 탐색 · 역할별 Subagent 격리

- **코어 도구 및 고속 탐색 (`agent/sandbox/{workspace_search,repo_map}.py` · `agent/ask_user_tool.py`)**: `deepagents` 코어 8종(`ls`, `glob`, `grep`, `read_file`, `write_file`, `edit_file`, `execute`, `task`) + `ask_user` 1종으로 고정하고, 내장 절차(`codebase-onboarding`, `verify`, `grill-me`, `codebase-architecture`)는 `domains/skills/builtin/<name>/SKILL.md`로 지연 로드합니다.
- **역할별 적응형 추론 & Subagent 격리 (`agent/subagents.py` · `model_adapter.py`)**: `explorer`(탐색 수집용)와 `reviewer`(결함 검토용)는 빈 `sub_messages` 루프와 `ReadOnlyToolGuardMiddleware`(`explorer` 35 · `reviewer` 40 스텝 상한) + `LoopGuardMiddleware`로 격리 실행되며 `explorer`만 `disable_thinking=True`로 `<think>` 지연을 줄입니다.

---

## 3. Middleware Pipeline (`domains/agent/middleware/`)

1. **`TodoListMiddleware`** *(LangChain)* — `write_todos` 작업 체크리스트 관리
2. **`deepagents` 기본 stack** — `FilesystemMiddleware`, `SubAgentMiddleware`, `create_summarization_middleware(model, backend)` (85% 도달 시 10% 보존 + 과거 쓰기 인자 절삭 + `/conversation_history/{session_id}.md` 백업 오프로드), `PatchToolCallsMiddleware`, `PromptCachingMiddleware`
3. **`SteeringQueueMiddleware`** *(`steering_queue.py`)* — 실행 중 `POST /api/sessions/{id}/steer` 인박스 지시를 `abefore_model`에서 주입
4. **`RunPromptMiddleware`** *(`run_prompt.py`)* — Prefix Cache 순서대로 정적 지침 → 모드 정책 → 워크스페이스/세션 경로 조립
5. **`DynamicMemoryMiddleware`** *(`run_prompt.py`)* — 매 턴 루트 `/AGENTS.md` 및 `/memories/project/AGENTS.md` 디스크 재로드
6. **`SubdirAgentsReadMiddleware`** *(`subdir_agents.py`)* — 하위 폴더 파일 첫 열람 시 로컬 `AGENTS.md` 지연 주입
7. **`LanguageGuardMiddleware`** *(`language_guard.py`)* — 비허용 CJK 한자 출력·잘못된 `\uXXXX` `grep`/`sed` 차단 및 이전 이력 정화
8. **`LoopGuardMiddleware`** *(`loop_guard.py`)* — 동일 도구·인자 3회 경고/5회 중단, `A↔B` 교차 루프 차단, 연속 무성과 탐색 전환 유도
9. **`ToolErrorMiddleware`** *(`tool_errors.py`)* — 일반 도구 오류를 `ToolMessage`로 변환하되 `(GraphBubbleUp, NodeCancelledError, asyncio.CancelledError)` 즉시 전파
10. **`ModelRetryMiddleware`** *(`model_retries.py`)* — 일시적 HTTP/엔드포인트 오류 백오프 재시도
11. **`GitEvidenceTracker`** *(`domains/agent/sandbox/git_evidence.py`, 비-미들웨어 턴 상태 추적기)* — 턴 스냅샷 및 `git status --porcelain=v2` diff 추적
12. **`VerificationLoopMiddleware`** *(`verification.py`)* — 검증 명령 종료 코드 추적 및 3-Strike 중단 가이드
13. **`ArtifactWorkflowMiddleware`** *(`artifact_workflow.py`)* — `Plan` 승인 게이트, `/artifacts/` 3대 문서 제한 및 `archive_plan_snapshot` 백업, `ShellGuard` 비가역·파괴적 명령 중심 HITL 인터럽트 조율
14. **`McpApprovalMiddleware`** *(`mcp_approval.py`)* — `Ask` 모드 읽기 전용 MCP 도구 필터링 및 `Plan`/`Auto` 모드 비읽기 전용 MCP 도구 실행 시 `mcp_tool_approval` HITL 인터럽트 조율
15. **`ReadOnlyToolGuardMiddleware`** *(`read_only_guard.py`, 서브에이전트 전용)* — `explorer`·`reviewer` 서브에이전트 루프의 쓰기/셸 도구 호출 원천 차단
16. **`WorkspaceWriteGuardMiddleware`** *(`workspace_write_guard.py`)* — `read_file` 성공 시 `FileReadTracker` 기록, 첫 변경 도구 시점 `WorkspaceLeaseRegistry` 지연 획득(최대 30초 대기 후 `workspace_busy` 알림), 엄격한 Read-before-Edit 및 stale-write 거부

---

## 4. 스토리지 · 동시성 · 보안 · 동기화 Revert

- **데이터 경로 · 마이그레이션 · 단일 직렬화 락 (`DATA_DIR`, `SQLITE_JOURNAL_MODE`, `shared/sqlite.py`)**: 로컬 `.data` + `WAL` 기본값, NAS 환경 `DELETE` 지원. `projects`·`sessions` 테이블 `is_pinned` 컬럼 자동 마이그레이션과 `AgentGraphCache`/`WorkspaceSearch` LRU 상한·고아 체크포인트 GC를 수행하며 `SQLiteDatabase.lock`을 LangGraph `AsyncSqliteSaver`와 공유합니다.
- **MCP 설정 저장 & 시크릿 마스킹 (`domains/agent/mcp/`)**: 전역(`DATA_DIR/mcp.json`), 프로젝트(`<repo>/.mcp.json`), 프로젝트별 토글(`mcp-settings.json`)을 관리하고 환경변수·HTTP 헤더 시크릿을 API 응답에서 `••••••••`로 마스킹하며 수정 시 기존 시크릿을 보존합니다.
- **도구 단위 지연 쓰기 리스 · Read-before-Edit · Git Worktree 병합**: `SessionWorktreeLifecycle`(`sessions/worktree_lifecycle.py`)이 `Local | Worktree` 전환, `git merge-tree --write-tree` 무접촉 충돌 미리보기·자동 커밋·Squash/`--no-ff` 병합, clean/dirty 삭제 정책(`WorktreeCleanupTarget`, `?worktree=keep|remove`)을 담당합니다.
- **Zero-Persistence 자격증명 보안 (`shared/llm_credentials.py`)**: `X-LLM-*` 헤더를 요청 단위로만 파싱하고 DB·로그(`SecretRedactionFilter`)·체크포인트에 평문을 남기지 않습니다.
- **동기화 Revert (`POST /api/sessions/{id}/revert`)**: `TurnCheckpointStore`(`WorkspaceScanBaseline`) SHA-256 역순 파일 복원 + `SQLiteSessionRepository` 메시지 절삭 + `DeepAgentHarness.reset_thread()` 및 `prior_messages` 재동기화를 하나로 묶어 처리합니다.

---

## 5. 프론트엔드 5-슬라이스 레이어링 (`Bulletproof React v2 + Zustand v5 + Astryx`)

프론트엔드는 **5개의 단방향 무순환 수직 슬라이스**로 구성되며 `frontend/src/__tests__/architectureBoundaries.test.ts`에서 TypeScript AST로 5슬라이스 집합, 단방향 DAG, 순환 참조 0건, 진입점(`index.ts`) 전용 교차 참조, 비테스트 모듈 `< 400` LOC, Astryx JSX 순수성, 레거시 엔드포인트 금지를 자동 강제합니다.

```text
frontend/src/
├── shared/       # http.ts · errors.ts(formatErrorMessage) · settings.ts · download.ts · markdown/ · ui/(SmallIcon: renderCompactIcon, ModalFrame, ConfirmAlert, RenameDialog)
├── features/
│   ├── workspace/  # projects(Add/Delete/Memory Dialogs + ProjectMemoryPane, useProjectsStore) + FileExplorerDrawer/FileTreeItems + DiffDrawer [타 피처 의존 0]
│   ├── skills/     # SkillsDialog/SkillsSettingsPane(4탭: Installed/GitHub URL/Upload/Discover) · SkillGitHubPane · SkillUploadPane · useSkillsStore [타 피처 의존 0]
│   ├── agent/      # SettingsDialog/LlmSettingsPane · McpDialog/McpSettingsPane/McpServerForm · ArtifactDrawer · PlanReviewBanner · useAgentStore · useMcpStore · useArtifactsStore [타 피처 의존 0]
│   ├── sessions/   # Composer · MessageStream · WorktreeBadge(아이콘 전용 Merge) · WorktreeMergeDialog · exportMarkdown · streamReducer · useSessionsStore [@/features/agent만 참조]
│   └── trail/      # AgentTrailView · TrailCanvasDock · TrailHeaderToolbar · TrailInspectorPanel · inspector/InspectorPrimitives · trace/(canvasRenderer, canvasWorld, canvasNodes, executionDag, turnDagBuilder, sessionTrace) · useTrailStore [@/features/{agent,sessions,workspace}만 참조]
└── app/          # workbenchUiStore.ts(settingsTab) · orchestration/* · shell/{WorkspaceShell,WorkspaceHeader,SidebarNav,SidebarProjectGroup,WorkbenchSettingsDialog,WorkbenchCommandPalette,RightInspectorDrawer}.tsx
```

- **컨텍스트 점유율 및 슬래시 커맨드 (`features/sessions/`)**: `ContextUsageMeter`, `SlashCommandMenu`(`/compact`, `/plan`, `/grill-me`, 프로젝트 활성 스킬 필터링), `QueuedMessagesDrawer`, GFM `.md` 내보내기(`exportMarkdown.ts`), `WorktreeMergeDialog`를 제공합니다.
- **스킬 & MCP UX (`features/skills/`, `features/agent/`)**: `Installed` / `GitHub URL` / `Upload` / `Discover` 4탭 스킬 관리 및 `stdio`/`Streamable HTTP`/`SSE` MCP 서버 연결 테스트·토글 패널을 제공하며, 좌측 하단 단일 `Settings` 버튼으로 여는 `WorkbenchSettingsDialog`(`LLM · Skills · MCP · Memory` 4탭 모달)에서도 통합 관리됩니다.
- **AGY 스타일 사이드바 · 정돈된 헤더 · 점진적 `Trail` (`app/shell/`, `features/trail/`)**:
  - `SidebarNav` + `SidebarProjectGroup`은 상단 돋보기(`Cmd/Ctrl+K` `CommandPalette`) · 컴팩트 `New Session` · `Projects` 폴더별 접기/펼치기 그룹 · 형제 `<ContextMenu>`(`Rename`, `Pin to top`, 확인 모달 `Delete`)를 제공합니다.
  - 상단 헤더(`WorkspaceHeader`)는 `[Chat | Trail]` 전환기를 제거하고 우측 인스펙터(`Files`, `Diff`, `Artifacts`), 우측 상단 라이트/다크 전환 버튼, 작업 중 라이브 상태 배지/Markdown 내보내기 아이콘만 유지합니다. `AgentTrailView`는 `Worked for ...` 버튼, 라이브 실행 배지, `Cmd/Ctrl+K`(`Open Execution Trail`)로 진입하고 `← Chat` 버튼으로 복귀합니다.
- **번들 최적화 & CI**: Vite/Rollup에서 지연 위젯(`CommandPalette`, `TreeList`, `Switch`, `Tab`, `TextArea` 등)이 초기 Eager 번들에 말리지 않도록 분리(`-11.2%` gzip)했으며 `.github/workflows/ci.yml`에서 백엔드·프론트엔드 검증을 자동 실행합니다.
