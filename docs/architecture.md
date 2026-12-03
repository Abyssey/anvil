# 시스템 아키텍처

로컬 파일시스템과 셸 위에서 동작하는 코딩 에이전트 **Anvil**의 6개 DDD Bounded Context, 모듈 경계, 에이전트 파이프라인, 컨텍스트 압축 및 Bulletproof React v2 프론트엔드 구조를 코드 기준으로 정리한 레퍼런스 문서입니다.

> Tool Calling 루프부터 5단계 Context 압축 전략·Subagent·Interrupt·Revert까지의 상세 원리는 **[코딩 에이전트 구현 Review (`docs/coding-agent-study.md`)](coding-agent-study.md)**를, 도메인 용어는 **[GLOSSARY.md](../GLOSSARY.md)**를 참고하세요.

---

## 1. 디렉터리 구조 및 6개 DDD Bounded Contexts

도메인 간 순환 참조와 프레임워크 결합을 차단하기 위해 백엔드를 **6개 Bounded Context(`projects`, `workspace`, `sessions`, `agent`, `artifacts`, `skills`)**와 공통 계층(`shared`)으로 분리하고, `tests/test_architecture_boundaries.py`에서 Python `ast` 모듈로 모든 `.py` 파일의 `import` 규칙과 캡슐화를 정적으로 검증합니다.

```text
backend/app/
├── main.py                        # FastAPI 앱 진입점 · lifespan(스토리지 검증, 상태 복구, HTTP 풀 종료) · SPA 서빙
├── shared/                        # config · errors · fs · diff_types · diff_parser · llm_credentials · sqlite · logging · http · dependencies
└── domains/
    ├── projects/                  # 프로젝트 등록·삭제 연쇄 정리(선택적 ?delete_workspace=true 실제 폴더/NAS 삭제 및 보호 경로 가드), ProjectMemoryStore(/memories/project/AGENTS.md)
    ├── workspace/                 # WorkspaceInspector(파일 트리, 프리뷰, Git diff, hunk revert, 안전 다운로드), git_cli
    ├── sessions/                  # SessionService, SQLiteSessionRepository, SessionStreamOrchestrator, /compact·/revert·/steer
    ├── agent/                     # DeepAgentHarness, ModelFactory, compaction, sandbox_mounts, shell_guard, skill_mount, checkpoints, subagents, middleware/*
    ├── artifacts/                 # 세션 산출물(implementation_plan · task · walkthrough) ArtifactStore 및 walkthrough_diff 청크 매핑
    └── skills/                    # 내장(builtin/{codebase-onboarding,verify,grill-me}/SKILL.md) · 전역 · 워크스페이스 SkillStore 및 skills.sh 클라이언트
```

```mermaid
flowchart TD
  UI["Web Client (React 19 + Zustand v5 + Astryx)\nREST · SSE · X-LLM-* + X-LLM-Context-Window"] --> HTTP["Thin FastAPI Routers + shared/http.py"]
  HTTP --> PROJ["projects\nProjectService · ProjectMemoryStore"]
  HTTP --> WS["workspace\nWorkspaceInspector · git_cli · /download"]
  HTTP --> SESS["sessions\nSessionService · SQLiteSessionRepository · StreamOrchestrator"]
  HTTP --> AGENT_HTTP["agent router\nllm-ping · prompt-preview"]
  HTTP --> SKILLS["skills\nSkillStore · skills.sh Client · Frontmatter"]
  HTTP --> ART["artifacts\nArtifactStore · Walkthrough Diff"]
  SESS --> PROJ
  SESS --> WS
  SESS --> ART
  SESS --> AGENT["agent\nDeepAgentHarness · ModelFactory · compaction\nsandbox_mounts · ShellGuard · TurnCheckpointStore"]
  AGENT --> ART
  PROJ & WS & SESS & AGENT & ART & SKILLS --> SHARED["shared (zero FastAPI imports except shared/http.py)"]
```

### 아키텍처 경계 불변 규칙 (`tests/test_architecture_boundaries.py`)

- **순수 stdlib / 단일 파서 모듈**: `domains/agent/cjk_guard.py`, `domains/artifacts/walkthrough_diff.py`, `shared/logging.py`는 Python 표준 라이브러리만 허용합니다. `domains/agent/shell_guard.py`는 stdlib + `tree_sitter`/`tree_sitter_bash`, `shared/diff_parser.py`는 stdlib + `unidiff`만 허용합니다.
- **순수 엔티티 (`entities.py`)**: `projects`, `sessions`, `skills`의 `entities.py`는 stdlib + `pydantic`만, `workspace`와 `artifacts`의 `entities.py`는 stdlib + `pydantic` + `shared.diff_types`만 허용합니다.
- **Context 격리**:
  - `projects`, `workspace`, `artifacts`, `skills`의 비라우터 모듈은 형제 도메인 및 `fastapi`/`starlette`를 참조하지 않습니다(`workspace`·`artifacts`는 추가로 `langchain*`/`langgraph`/`deepagents`도 금지).
  - `domains/agent/*`(단 `router.py` 제외)는 `domains.projects`, `domains.sessions`, `fastapi`/`starlette`를 참조하지 않으며 모든 `*Middleware` 클래스는 `domains/agent/middleware/` 아래에만 위치합니다.
- **Thin Encapsulated Routers**: 모든 `router.py`에서 `sqlite3`, `aiosqlite`, `deepagents`, `langgraph`, `subprocess` 직접 `import` 및 `.repo` / `.memory_store` / `.registry` 내부 속성 직접 접근을 금지합니다. 엔드포인트는 도메인 Ownership(`/api/agent/llm-ping`, `/api/agent/prompt-preview`, `/api/workspace/download`, `/api/sessions/{id}/compact`)을 따릅니다.
- **Zero Production Fakes**: `backend/app/` 내부에는 테스트 더블이나 Mock LLM을 절대 두지 않습니다(`tests/fakes/` 전용).

---

## 2. 에이전트 하네스 · Virtual FS · Subagent · 컨텍스트 압축

단일 서버 프로세스에서 여러 프로젝트와 세션이 동시에 실행되더라도 상태가 섞이지 않도록 **컴파일된 LangGraph 인스턴스는 `(설정 지문 + 유효 context_window, 실행 모드)` 키로 LRU 캐시에서 재사용**하고, 실행 경로·권한 객체(`RunCatalog`)는 비동기 요청별 `ContextVar`(`RunContext`)로 격리합니다.

- **커넥션 풀 공유 & `profile` 주입 (`model_adapter.py`)**: `ModelFactory`는 단일 `httpx.Client` / `httpx.AsyncClient`(`trust_env=False`, `max_retries=0`) 풀을 공유하고 종료 시 `aclose()`로 해제합니다. `build(creds)`는 `ReasoningChatOpenAI`에 **`profile={"max_input_tokens": creds.effective_context_window}`**를 전달해 `deepagents`의 85% 자동 요약/인자 절삭 임계치가 모델 한도에 맞춰 자동 활성화되도록 합니다.
- **조건부 이력 시딩 & 압축 슬라이스 (`sessions/service.py`)**: 이미 LangGraph 스레드 체크포인트가 있는 세션은 매 턴 DB를 재조회하지 않으며, 신규 스레드·`Revert`·`/compact`로 체크포인트가 초기화된 스레드에만 `_active_context_messages()`(가장 마지막 `compaction` 요약 메시지 이후 구간)를 `prior_messages`로 주입합니다.
- **수동 요약 압축 (`agent/compaction.py` · `POST /api/sessions/{id}/compact`)**: 사용자가 `/compact [focus]` 또는 컨텍스트 미터의 `Compact` 버튼을 실행하면 활성 대화 이력을 구조화된 4개 섹션 한국어 요약(`세션 목표`, `핵심 결정`, `수정된 파일/산출물`, `검증/다음 단계`)으로 압축하고, `CompactionMetadata`를 `metadata_json`에 영속화한 뒤 `DeepAgentHarness.reset_thread()`로 LangGraph 체크포인트를 깨끗이 초기화합니다.

### Virtual Filesystem 마운트 구조 (`sandbox_mounts.py`)

| 가상 경로 | 실제 연결 대상 | 실행 모드별 권한 |
| :--- | :--- | :--- |
| `/` (기본 워크스페이스) | 선택한 로컬 Git 저장소 / 폴더 | `Ask`: 읽기 전용(`VirtualWorkspaceRouter`) / `Plan`·`Auto`: `GuardedLocalShellSandbox` |
| `/artifacts/` | `{DATA_DIR}/artifacts/{session_id}/` | 세션 격리 문서(`implementation_plan.md`, `task.md`, `walkthrough.md`) |
| `/memories/project/` | `{DATA_DIR}/memories/projects/{project_id}/` | 프로젝트 장기 기억(`AGENTS.md`), `Ask` 및 승인 전 `Plan`은 읽기 전용 |
| `/skills/` | `builtin/` + `{DATA_DIR}/skills/` + 워크스페이스 `.agents/skills/` | 읽기 전용 가상 병합(`SkillMount` / `skill_mount.py`) |

### 코어 도구 · Built-in 스킬 · 읽기 전용 Subagent

- **코어 도구 및 Progressive Disclosure**: `deepagents` 코어 8종(`ls`, `glob`, `grep`, `read_file`, `write_file`, `edit_file`, `execute`, `task`) + `ask_user` 1종으로 고정하고, 내장 절차(`codebase-onboarding`, `verify`, `grill-me`)는 `domains/skills/builtin/<name>/SKILL.md`로 지연 로드합니다.
- **Subagent 격리 (`subagents.py`)**: `explorer`와 `reviewer`는 빈 `sub_messages` 루프와 `ReadOnlyToolGuardMiddleware`로 격리 실행되며 `lc_subagent_tool_call_id`로 부모 `task`와 연결됩니다.

---

## 3. Middleware Pipeline (`domains/agent/middleware/`)

1. **`TodoListMiddleware`** *(LangChain)* — `write_todos` 작업 체크리스트 관리
2. **`deepagents` 기본 stack** — `FilesystemMiddleware`(대형 출력 오프로드), `SubAgentMiddleware`, `create_summarization_middleware(model, backend)` (모델 `profile["max_input_tokens"]`의 **85% 도달 시 10% 최근 이력 보존 + 과거 `write_file`/`edit_file` 인자 선행 절삭 + `/conversation_history/{session_id}.md` 백업 오프로드**), `PatchToolCallsMiddleware`, `PromptCachingMiddleware`
3. **`SteeringQueueMiddleware`** *(`steering_queue.py`)* — 실행 중 `POST /api/sessions/{id}/steer` 인박스 지시를 `abefore_model`에서 주입
4. **`RunPromptMiddleware`** *(`run_prompt.py`)* — Prompt Prefix Cache 순서를 지켜 정적 지침 → 모드 정책 → 워크스페이스/세션 경로 순 조립
5. **`DynamicMemoryMiddleware`** *(`run_prompt.py`)* — 매 턴 루트 `/AGENTS.md` 및 `/memories/project/AGENTS.md` 디스크 재로드
6. **`SubdirAgentsReadMiddleware`** *(`subdir_agents.py`)* — 하위 폴더 파일 첫 열람 시 로컬 `AGENTS.md` 지연 주입
7. **`LanguageGuardMiddleware`** *(`language_guard.py`)* — 비허용 CJK 한자 출력·잘못된 `\uXXXX` `grep`/`sed` 차단 및 이전 이력 정화
8. **`ToolErrorMiddleware`** *(`tool_errors.py`)* — 일반 도구 오류를 `ToolMessage`로 변환하되 `(GraphBubbleUp, NodeCancelledError, asyncio.CancelledError)` 즉시 전파
9. **`ModelRetryMiddleware`** *(`model_retries.py`)* — 일시적 HTTP/엔드포인트 오류 백오프 재시도
10. **`GitEvidenceMiddleware`** *(`git_evidence.py`)* — 턴 스냅샷 및 `git status --porcelain=v2` diff 추적
11. **`VerificationLoopMiddleware`** *(`verification.py`)* — 검증 명령 종료 코드 추적 및 3-Strike 중단 가이드
12. **`ArtifactWorkflowMiddleware`** *(`artifact_workflow.py`)* — `Plan` 승인 게이트, 검증 기준 파일(`ShellGuard.is_verifier_rule_path`) 보호, HITL 인터럽트 조율

---

## 4. 스토리지 · 동시성 · 보안 · 동기화 Revert

- **데이터 경로 & 저널 모드 (`DATA_DIR`, `SQLITE_JOURNAL_MODE`)**: 로컬 `.data` + `WAL` 기본값, NAS 환경 `DELETE` 지원. 기동 시 `verify_storage_writable()` 및 `recover_interrupted_runs()` 수행.
- **동시 실행 차단 및 안전 파일/폴더 작업**: 동일 세션 중복 SSE는 `409 SESSION_RUNNING`으로 차단합니다. 파일 다운로드는 `GET /api/workspace/download`가 `fs.resolve_confined(..., reject_root=True)` + `is_file()` 검증 후 `Content-Disposition: attachment` 및 `X-Content-Type-Options: nosniff`로 응답하며, 프로젝트 삭제(`DELETE /api/projects/{id}?delete_workspace=true`)는 기본 DB·메모리 삭제 외에도 사용자 명시 동의 시 루트·시스템·홈·`DATA_DIR`·기본 워크스페이스·심볼릭 링크·다른 등록 프로젝트 포함 상위 폴더를 차단한 뒤 실제 워크스페이스/NAS 디렉터리까지 안전하게 제거합니다(`.git` 읽기 전용 파일 권한 해제 및 NAS 일시 잠금 재시도 포함).
- **Zero-Persistence 자격증명 보안 (`shared/llm_credentials.py`)**: `X-LLM-Base-Url`, `X-LLM-Model`, `X-LLM-Api-Key`, `X-LLM-Enable-Thinking`, `X-LLM-Context-Window`를 요청 단위로만 파싱하고 DB·로그(`SecretRedactionFilter`)·체크포인트에 평문을 남기지 않습니다.
- **동기화 Revert (`POST /api/sessions/{id}/revert`)**: `TurnCheckpointStore` SHA-256 역순 파일 복원 + `SQLiteSessionRepository` 메시지 절삭 + `DeepAgentHarness.reset_thread()` 및 `prior_messages` 재동기화를 하나로 묶어 처리합니다.

---

## 5. 프론트엔드 레이어링 (`Bulletproof React v2 + Zustand v5 + Astryx`)

프론트엔드는 백엔드 6개 Bounded Context를 그대로 미러링하며 `frontend/src/__tests__/architectureBoundaries.test.ts`에서 TypeScript AST로 레이어 방향, barrel import, 비테스트 모듈 `< 400` LOC, JSX 순수성, 레거시 엔드포인트 금지를 강제합니다.

```text
frontend/src/
├── shared/       # http.ts · settings.ts (X-LLM-Context-Window) · download.ts · markdown/ · ui/ (app/features 참조 금지)
├── features/     # {projects, workspace, sessions, agent, artifacts, skills}/ (형제 간 @/features/<name> barrel만 허용)
└── app/          # stores/workbenchUiStore.ts · orchestration/{workbenchActions,sessionLifecycle,streamCoordinator,queueActions}.ts · shell/WorkspaceShell.tsx
```

- **컨텍스트 점유율 및 슬래시 커맨드 (`features/sessions/`)**:
  - `ContextUsageMeter.tsx` (`contextUsage.ts`): 마지막 **루트 모델 스텝**(서브에이전트 제외)의 `input_tokens + output_tokens` 실측값과 압축 경계 이후 추정치를 조합해 컴포저 하단 `Context X%` + `Popover`(`ProgressBar` 및 `Compact (/compact)`)로 표시합니다.
  - `SlashCommandMenu.tsx` (`slashCommands.ts`): 입력창에서 `/` 입력 시 `/compact [focus]`, `/plan [요청]`, `/grill-me [주제]` 및 설치된 스킬 목록을 키보드(`↑↓`, `Tab`, `Enter`, `Esc`, IME 안전)와 마우스로 선택·실행합니다.
  - `QueuedMessagesDrawer.tsx`: `Composer` 폭(`ResizeObserver`)을 실측해 `maxWidth`를 제한하고 `< 460px`에서는 버튼(`Steer`, `Edit`, `Remove`)을 두 번째 행으로 자동 줄바꿈해 좁은 화면 잘림을 방지합니다.
- **관측성 (`Chat | Trail`) & 인스펙터**: 상단 `Chat | Trail` 스위처를 통해 4단계 `AgentTrail` DAG 및 노드 입출력/프롬프트 프리뷰(`/api/agent/prompt-preview`)를 확인하고, 우측 드로어(`Files`, `Diff`, `Artifacts`)에서 파일 프리뷰·우클릭 다운로드·아티팩트 저장을 수행합니다.
