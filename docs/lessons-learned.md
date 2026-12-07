# Lessons Learned (L&L) — 멀티 세션 멈춤 · 탐색/웹 점검 지연 오답노트

> 이 문서는 Anvil 개발 중 실제로 겪은 **(1) 채팅 2개 이상 동시 실행 시 이전/다른 세션이 멈추던 장애**와 **(2) 코드 탐색 및 웹 UI 점검이 비정상적으로 오래 걸리던 병목**에서 무엇이 잘못 설계되어 있었는지, 왜 초기 직관(*"2500 스텝 상한 때문에 느린가?"*)만으로는 반쪽짜리 진단이었는지, 그리고 각 문제를 어떤 아키텍처와 회귀 테스트로 해결했는지 정리한 엔지니어링 오답노트입니다.
> 전체 시스템 구조는 [시스템 아키텍처](architecture.md)와 [코딩 에이전트 구현 Review](coding-agent-study.md)를 참고하세요.

---

## 한눈에 보기

| 구분 | 겪은 증상 | 잘못된 설계 / 근본 원인 | 해결 및 핵심 교훈 (L&L) | 회귀 방지 테스트 |
| --- | --- | --- | --- | --- |
| **L&L 1. FE 스트림 생명주기** | 채팅 A 작업 중 새 채팅 B나 다른 프로젝트로 이동하면 채팅 A가 조용히 중단됨 | 단일 전역 `activeAbortController`·단일 스트림 상태가 화면 전환(`resetActiveSessionView`) 시 스트림을 강제 취소 | **화면 포커스와 스트림 생명주기 분리**: 세션별 `controllersBySession`·`streamingBySession` 맵으로 백그라운드 실행 유지 (`Stop`/삭제 시에만 중단) | [`parallelStreaming.test.ts`](../frontend/src/features/sessions/__tests__/parallelStreaming.test.ts)<br>[`AppIntegration.test.tsx`](../frontend/src/app/__tests__/AppIntegration.test.tsx) |
| **L&L 2. BE 동시성 · 읽기/쓰기 경계 & Worktree** | 동시 세션 시 DB 잠금/폴백 충돌 위험 또는 읽기·쓰기 경계 모호, 시작 시점 `409` 과잉 차단 | 별도 DB 락 + 비원자적 모델 폴백 + 실행 시작 시 Auto 모드만으로 `409 WORKSPACE_BUSY` 판정 + Read-before-Edit·Worktree 격리 부재 | `SQLiteDatabase.lock` 공유 + `_param_snapshot()` 원자적 폴백 + **Claude Code/Codex/AGY 2026 패턴 반영**(도구 호출 단위 30초 지연 쓰기 리스, 엄격한 Read-before-Edit, `ShellGuard.is_read_only_command`, `Local \| Worktree` 세션 격리) | [`test_parallel_sessions_api.py`](../tests/integration/test_parallel_sessions_api.py)<br>[`test_workspace_lease.py`](../tests/unit/test_workspace_lease.py)<br>[`test_workspace_write_guard.py`](../tests/unit/test_workspace_write_guard.py)<br>[`test_worktree_sessions_api.py`](../tests/integration/test_worktree_sessions_api.py) |
| **L&L 3. `async def` 내부 블로킹 I/O** | 한 세션이 탐색·저장하는 동안 다른 세션의 SSE 스트림도 덩달아 멈칫함 | `async def` 내부에서 동기 디스크 I/O·순차 프로젝트 검증·미승인 `Plan` 1단계의 `capture_baseline()` 해시 스캔 실행 | 이벤트 루프 내 동기 디스크 작업을 `asyncio.to_thread` / `asyncio.gather`로 오프로드하고 `Plan` 1단계 베이스라인 스캔 생략 | [`test_parallel_sessions_api.py`](../tests/integration/test_parallel_sessions_api.py) |
| **L&L 4. 탐색 도구 O(N) 스캔** | 코드/웹 점검 한 번에 수십 초~타임아웃 발생 (`glob` `3.8s`, `grep` `15s` 타임아웃) | `deepagents` 기본 `FilesystemBackend`가 무시 디렉터리 없이 `node_modules`·`.venv`까지 `rglob("*")`로 전수 스캔 → 잘린 결과로 모델이 재검색 반복 | 스텝 수보다 **도구 1회 I/O 지연과 노이즈 비율부터 계측**: `PrunedFilesystemBackend`로 17개 무거운 디렉터리 차단 (`glob` `131x`·`grep` `154x` 단축) | [`test_workspace_search_and_loop_guard.py`](../tests/unit/test_workspace_search_and_loop_guard.py) |
| **L&L 5. 초기 컨텍스트 부재** | 매 턴 첫 2~5스텝을 루트 `ls`/`glob` 더듬기에 소비 | 프롬프트에 저장소 디렉터리 지형도 없이 매번 블라인드 탐색 시작 | `0.5 ms` 캐시 2단계 `<workspace_layout>` Repo Map 선주입(전체 트리 대신 2단계 요약으로 프롬프트 비대화도 방지) | [`test_workspace_search_and_loop_guard.py`](../tests/unit/test_workspace_search_and_loop_guard.py) |
| **L&L 6. 단순 카운터 루프 제어** | 상한이 높으면 무한 루프 방치, 상한만 깎으면 큰 작업 중도 포기 | 스텝 숫자(`2500`/`450`)만으로 막힌 루프와 정당한 장기 작업을 동시에 통제하려 함 | 예산(`1500` / 소프트 `296`)은 유지하되 **행동 패턴 서킷 브레이커(`LoopGuardMiddleware`)**로 반복·`A↔B` 교차·빈 결과 루프만 선별 차단 | [`test_workspace_search_and_loop_guard.py`](../tests/unit/test_workspace_search_and_loop_guard.py) |
| **L&L 7. 서브에이전트 Thinking 일괄 적용** | 단순 파일 위치 파악에도 긴 `<think>` 추론 토큰이 매 스텝 생성되어 왕복 지연 누적 | 설계용 메인·비평용 `reviewer`와 단순 탐색용 `explorer`에 동일한 Thinking 설정 적용 | 역할 난이도별 모델/예산 차등 라우팅: `explorer`(`35`스텝)는 `disable_thinking=True`, 메인·`reviewer`(`40`스텝)는 Thinking 유지 | [`test_workspace_search_and_loop_guard.py`](../tests/unit/test_workspace_search_and_loop_guard.py) |

---

## 상세 오답노트 (What Went Wrong & Lessons Learned)

### L&L 1. [FE 오케스트레이션] 화면 전환(View Switch)과 스트림 생명주기를 결합한 단일 전역 상태

- **증상**: 세션 1에서 작업을 시작한 뒤 새 세션 2를 열거나 다른 프로젝트로 전환하면 세션 1의 작업이 완료되지 않고 멈추거나 끊어졌습니다.
- **잘못된 부분 (원인)**:
  - 프론트엔드 스트림 조율기가 모듈 전역에 **단 하나의 `activeAbortController`와 Promise**만 보유하고 있었습니다.
  - 다른 세션·프로젝트를 선택할 때 호출되는 화면 초기화 경로(`resetActiveSessionView()`)가 기존 화면의 상태를 비우는 김에 `abortActiveStream()`까지 호출해, 사용자가 취소하지도 않은 백그라운드 SSE 연결을 끊어버렸습니다.
  - 상태 스토어 역시 단일 `isStreaming` · `streamingAssistant` 필드만 들고 있어 비활성 세션이 백그라운드에서 보내오는 토큰·도구 이벤트를 적재하거나 복귀 시 복원할 구조가 없었습니다.
- **해결 및 교훈 (L&L)**:
  - **UI 포커스(Active View)와 백그라운드 실행 생명주기(Execution Lifecycle)는 완전히 분리되어야 합니다.**
  - `controllersBySession` · `streamPromisesBySession` 맵과 스토어의 `streamingBySession` (`SessionStreamEntry`) · `errorsBySession` 맵으로 스트림을 세션 ID 단위로 격리하고, `resetActiveSessionView()`는 활성 화면 포인터만 전환하도록 고쳤습니다.
  - 스트림 중단은 오직 사용자의 명시적 `Stop` 클릭, 또는 해당 세션/프로젝트 삭제 시에만 실행되며, 세션에 다시 들어가면 진행 중인 라이브 스트림 상태와 대기 중 로컬 메시지가 그대로 복원됩니다.
- **관련 파일**: [`streamCoordinator.ts`](../frontend/src/app/orchestration/streamCoordinator.ts), [`sessionLifecycle.ts`](../frontend/src/app/orchestration/sessionLifecycle.ts), [`workbenchActions.ts`](../frontend/src/app/orchestration/workbenchActions.ts), [`store.ts`](../frontend/src/features/sessions/store.ts), [`parallelStreaming.test.ts`](../frontend/src/features/sessions/__tests__/parallelStreaming.test.ts)

---

### L&L 2. [BE 동시성 · 읽기/쓰기 경계] 이중 락 · 폴백 경쟁 · 모드 단위 409 과잉 차단 → 2026 3종 베스트 프랙티스 통합

- **증상**: 두 세션을 동시에 돌릴 때 DB 경합(`SQLITE_BUSY`)이나 모델 폴백 충돌 위험이 있었고, 1차 수정에서 도입한 *"실행 시작 시점 모드(Auto) 기준 `409 WORKSPACE_BUSY`"*는 읽기/탐색만 하려는 Auto 세션까지 처음부터 막아 병렬성을 과도하게 떨어뜨렸습니다. 반면 읽지 않은 파일이나 외부에서 바뀐 파일을 덮어쓰는 stale-write 위험은 남아 있었습니다.
- **2026 업계 베스트 프랙티스 비교 (Claude Code · Codex app · Antigravity)**:

| 항목 | Claude Code | Codex app | Google Antigravity | Anvil 2차 개선 (현재) |
| --- | --- | --- | --- | --- |
| 같은 폴더 다중 세션 | 시작 차단 없음, 파일 단위 `readFileState`로 덮어쓰기 방지 | Local 모드는 공유 폴더(충돌 위험 감수) | Local 모드는 공유 폴더 | **시작 시 `409` 제거**, 첫 쓰기 시점 30초 지연 리스 (`Revert`만 `409`) |
| 읽기·쓰기 판정 | 도구 호출 단위 `isReadOnly` / `isConcurrencySafe` (Bash 명령별) | — | `/teamwork` 파일 배타 소유권 | **`ShellGuard.is_read_only_command`** + 워크스페이스 쓰기 도구만 리스 |
| Stale-Write 보호 | 엄격한 Read-before-Edit + `modified since read` 거부 | — | — | **엄격한 `FileReadTracker`** (`mtime_ns`, `size`, `sha256` 검증, `touch` 허용) |
| 병렬 격리 | `--worktree` / `.claude/worktrees/` | 생성 시 **Local \| Worktree** (`$CODEX_HOME/worktrees`) | **Local \| New Worktree** | 빈 세션 **`Local \| Worktree`** (`DATA_DIR/worktrees/<sid>/`, `.worktreeinclude`) |
| 병합/정리 | 수동 병합, clean 자동 삭제, 변경 있으면 Keep/Remove | 수동 병합 | 수동 병합 | clean 자동 정리·Keep/Remove 모달 + **무접촉 `git merge-tree --write-tree` 미리보기 & Squash/`--no-ff` 병합** |

- **잘못된 부분 (원인)**:
  1. **이중 SQLite 락 분리**: 앱 저장소(`SQLiteDatabase`)와 LangGraph 체크포인터(`AsyncSqliteSaver`)가 같은 `.data/sessions.db`를 쓰면서 서로 다른 `asyncio.Lock`을 사용해 `DELETE` 저널(NAS 등) 동시 쓰기 충돌 위험이 있었습니다.
  2. **모드 단위의 거친 실행 시작 잠금**: 실행이 시작될 때 `Auto` 모드라는 이유만으로 폴더 전체를 잠그면, 실제로는 코드를 읽기만 하는 동안에도 형제 세션이 시작조차 못 했습니다.
  3. **Read-before-Edit · 셸 분류 · Worktree 격리 부재**: 세션이 읽지 않았거나 승인 대기/외부 편집으로 바뀐 파일을 그대로 덮어쓸 수 있었고, 같은 저장소에서 두 기능을 완전히 독립적으로 개발할 Git worktree 경로도 없었습니다.
  4. **공유 `ReasoningChatOpenAI` 폴백 경쟁 조건**: LRU 캐시에서 모델 인스턴스를 공유할 때 동시 `400 BadRequestError` 폴백이 서로의 플래그 변경을 덮어쓸 수 있었습니다.
- **해결 및 교훈 (L&L)**:
  - **공유 DB 직렬화 & 원자적 폴백**: `saver.setup()` 전에 `SQLiteDatabase.lock`을 `AsyncSqliteSaver.lock`으로 연결하고, `ReasoningChatOpenAI`는 `_param_snapshot()` + `_should_retry_fallback()` 비교로 동시 폴백 시에도 재시도를 보장합니다.
  - **실행 시작이 아니라 첫 변경성 도구 호출 시점에 리스를 잡아야 합니다**: `WorkspaceLeaseRegistry`를 도입해 `Ask` 및 탐색 단계(`ls`/`glob`/`grep`/`read_file`/조회용 `execute`)는 완전 병렬로 실행하고, 첫 `write_file`/`edit_file`/`delete` 또는 비조회 `execute` 시점에만 최대 `30초` 비동기 대기 후 리스를 잡습니다(초과 시 `ToolMessage(status=error)` + `workspace_busy` SSE 배너, 턴 `finally`에서 `asyncio.shield`로 반드시 해제).
  - **엄격한 Read-before-Edit로 stale 덮어쓰기를 원천 차단합니다**: `FileReadTracker`가 세션별(Ask 읽기 포함)·디스크 기준 `(mtime_ns, size, sha256)`를 추적해 읽지 않은 기존 파일 또는 읽은 뒤 내용이 바뀐 파일의 수정을 즉시 거부합니다.
  - **Codex/Antigravity 방식 `Local | Worktree` 단일 선택으로 진짜 병렬 구현을 지원합니다**: 빈 Git 세션에서 `Worktree`를 켜면 `DATA_DIR/worktrees/<session_id>/`(`worktree-<id8>`, `.worktreeinclude` 미추적 파일 복사)에서 독립 실행되고, 삭제 시 clean이면 자동 제거·변경 있으면 Keep/Remove를 묻습니다.
- **관련 파일**: [`sqlite.py`](../backend/app/shared/sqlite.py), [`workspace_lease.py`](../backend/app/domains/agent/sandbox/workspace_lease.py), [`file_read_state.py`](../backend/app/domains/agent/sandbox/file_read_state.py), [`workspace_write_guard.py`](../backend/app/domains/agent/middleware/workspace_write_guard.py), [`worktrees.py`](../backend/app/domains/workspace/worktrees.py), [`service.py`](../backend/app/domains/sessions/service.py), [`test_parallel_sessions_api.py`](../tests/integration/test_parallel_sessions_api.py), [`test_workspace_lease.py`](../tests/unit/test_workspace_lease.py), [`test_workspace_write_guard.py`](../tests/unit/test_workspace_write_guard.py), [`test_worktree_sessions_api.py`](../tests/integration/test_worktree_sessions_api.py), [`worktreeAndNotice.test.tsx`](../frontend/src/features/sessions/__tests__/worktreeAndNotice.test.tsx)

---

### L&L 3. [BE 비동기 런타임] `async def` 내부에 방치된 동기 파일시스템 I/O가 이벤트 루프를 멈춤

- **증상**: 한 세션이 실행되거나 프로젝트/아티팩트 목록을 처리할 때 다른 세션의 SSE 스트리밍 응답까지 함께 지연되거나 멈춘 것처럼 보였습니다.
- **잘못된 부분 (원인)**:
  - 엔드포인트와 미들웨어가 `async def`로 작성되어 있어 자동으로 비동기 병렬 처리가 될 것이라 가정했지만, 내부에서 동기 디스크 입출력이 Python `asyncio` 이벤트 루프 스레드를 직접 막고 있었습니다.
  - 구체적으로 `ArtifactStore` 발행·쓰기, 하위 경로 서브에이전트 탐색(`subdir_agents`), 스킬 목록 조회(`skills/router.py`), 프로젝트 목록 순차 검증(`list_projects()`), 그리고 특히 **읽기 전용인 승인 전 `Plan` 1단계에서까지 호출되던 `capture_baseline()` 전체 파일 해시 스캔**이 이벤트 루프를 점유했습니다.
- **해결 및 교훈 (L&L)**:
  - **`async def` 선언 자체가 논블로킹을 보장하지 않습니다.** 이벤트 루프 위에서 도는 동기 파일 I/O 한 줄이 모든 동시 사용자의 SSE 전송을 멈춥니다.
  - 동기 파일·디렉터리 I/O는 `asyncio.to_thread`로 스레드 풀에 오프로드하고, `list_projects()`는 `asyncio.gather`로 병렬화했으며, 파일 변경이 일어나지 않는 미승인 `Plan` 1단계에서는 `capture_baseline()` 호출 자체를 건너뛰도록 수정했습니다.
- **관련 파일**: [`harness.py`](../backend/app/domains/agent/harness.py), [`artifact_workflow.py`](../backend/app/domains/agent/middleware/artifact_workflow.py), [`subdir_agents.py`](../backend/app/domains/agent/middleware/subdir_agents.py), [`project_service.py`](../backend/app/domains/workspace/project_service.py), [`router.py`](../backend/app/domains/skills/router.py)

---

### L&L 4. [탐색 도구 I/O] 스텝 상한(`2500`)만 의심하고 `FilesystemBackend`의 `node_modules`·`.venv` 전수 스캔을 놓침

- **증상**: 코드베이스나 웹 UI 점검 시 작업이 지나치게 오래 걸리거나 중간에 끝나지 않았습니다. 처음에는 *"재귀/스텝 상한을 `2500`까지 올려서 느려진 것인가?"*라고 추정했습니다.
- **잘못된 부분 (원인)**:
  - `2500`은 실행 가능한 **최대 상한(상한선)**일 뿐, 모델이 필요 이상으로 오래 도는 **원인**은 **도구 1회 호출의 극단적인 I/O 지연과 잘린(truncated) 검색 결과**에 있었습니다.
  - `deepagents` 기본 `FilesystemBackend`는 무시할 디렉터리 목록 없이 워크스페이스 전체를 `rglob("*")`로 순회했습니다. 이 저장소(`/home/abyss/projects/coding_agent`) 기준 실측 결과:
    - `glob("**/*.tsx")`: **`3,806.4 ms`**, `1,147`건 반환 (이 중 **`1,095`건이 `node_modules` 내부 파일** — 실제 소스는 `52`건)
    - `grep("WorkspaceShell")`: **`15,039.1 ms` 타임아웃**, `truncated=True`, 매칭 **`1`건**만 반환하고 중단
  - 검색이 타임아웃되거나 `node_modules` 노이즈만 돌아오자, 모델이 *"파일을 못 찾았다"*고 오판해 검색어를 바꿔가며 재호출을 반복하는 **2차 루프 증폭**이 발생했습니다.
- **해결 및 교훈 (L&L)**:
  - **에이전트가 느릴 때는 스텝 상한부터 깎기 전에, 도구 1회 실행 시간(ms)과 반환 결과의 유효 신호/노이즈 비율부터 계측해야 합니다.**
  - `os.walk(..., followlinks=False)` 순회 시 `IGNORED_SEARCH_DIRS`(`.git`, `node_modules`, `.venv`, `venv`, `__pycache__`, `dist`, `build`, `.next`, `.nuxt`, `.svelte-kit`, `coverage`, `.data`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `target`, `.tox` 등 17종) 진입 자체를 생략하는 `PrunedFilesystemBackend` · `PrunedLocalShellSandbox`와 `DEFAULT_GREP_MAX_COUNT=250`을 구현했습니다.
  - 동일 저장소 벤치마크 개선 결과: `glob("**/*.tsx")` **`28.9 ms` (`52`건, `truncated=False`, `131x` 단축)**, `grep("WorkspaceShell")` **`97.7 ms` (`6`건, `truncated=False`, `154x` 단축 및 누락 0)**.
- **관련 파일**: [`workspace_search.py`](../backend/app/domains/agent/sandbox/workspace_search.py), [`sandbox_mounts.py`](../backend/app/domains/agent/sandbox/sandbox_mounts.py), [`test_workspace_search_and_loop_guard.py`](../tests/unit/test_workspace_search_and_loop_guard.py)

---

### L&L 5. [초기 컨텍스트] 저장소 상위 구조 정보 없이 매 턴 블라인드 탐색(`ls`/`glob`)부터 시작

- **증상**: 대화 시작이나 새 질문마다 에이전트가 프로젝트 구조를 파악하기 위해 루트 `ls`, 하위 `ls`, 패턴 추정 `glob`을 여러 턴에 걸쳐 반복 호출했습니다.
- **잘못된 부분 (원인)**:
  - 실행 시스템 프롬프트에 현재 워크스페이스의 기본 디렉터리 레이아웃이 없어, 매번 첫 2~5스텝을 초기 지형 파악에 낭비하고 있었습니다.
- **해결 및 교훈 (L&L)**:
  - **경량 2단계 Repo Map을 캐시해 프롬프트에 선주입하면 초반 블라인드 탐색 왕복을 크게 줄일 수 있습니다.** (단, 전체 파일 트리를 다 넣으면 컨텍스트를 낭비하므로 2단계 깊이까지만 요약합니다.)
  - `build_compact_repo_map`이 무시 디렉터리를 제외한 2단계 `<workspace_layout>` 요약을 LRU 캐시(`357 chars built in 0.5 ms`)로 생성해 실행 프롬프트에 주입하도록 개선했습니다.
- **관련 파일**: [`workspace_search.py`](../backend/app/domains/agent/sandbox/workspace_search.py), [`run_prompt.py`](../backend/app/domains/agent/middleware/run_prompt.py), [`prompt_inspector.py`](../backend/app/domains/agent/prompt_inspector.py)

---

### L&L 6. [루프 제어] 단순 스텝 숫자(`2500` / `450`)만으로 무한 루프와 정당한 대형 작업을 함께 제어하려 한 한계

- **증상**: 단순 숫자 스텝 제한만 낮추면 복잡한 다중 파일 수정 작업의 완주율·정확도가 떨어지고, 반대로 숫자 상한만 높게 두면 막힌 탐색 루프에 빠졌을 때 수백 스텝 동안 헛돌며 시간과 토큰을 소진했습니다.
- **잘못된 부분 (원인)**:
  - *"에이전트가 제자리에서 헛돌고 있는가?"*라는 **질적 정체** 문제를 단순 **양적 카운터(스텝 횟수)** 하나로 해결하려 한 것이 근본적인 한계였습니다.
- **해결 및 교훈 (L&L)**:
  - **최대 작업 예산과 무한 루프 차단은 서로 다른 축으로 분리해야 합니다.**
  - 예산은 `max_recursion_limit=1500` (`soft_step_limit=296`, `explorer_max_steps=35`, `reviewer_max_steps=40`)으로 충분한 여유를 유지하되, `LoopGuardMiddleware` (`scope="root"` / 무상태 `scope="subagent"`)가 **행동 기반 서킷 브레이커**로 동작하도록 구현했습니다:
    - 동일 도구+정규화 인자 `3회` 반복 경고 / `5회` 도달 시 즉시 도구 차단(`force_wrap_up`)
    - `A↔B` 교차 핑퐁 `2쌍(4회)` 경고 / `3쌍(6회)` 도달 시 즉시 차단
    - `glob`/`grep`/`ls`/`read_file` 연속 `6회` 빈 결과·오류 누적 시 전략 전환 경고
    - 파일 수정(`edit_file`·`write_file`)으로 실질적 진전이 발생하면 `reset_on_mutation()`으로 카운터를 초기화해 정당한 대형 작업은 방해하지 않음
- **관련 파일**: [`loop_guard.py`](../backend/app/domains/agent/middleware/loop_guard.py), [`run_context.py`](../backend/app/domains/agent/run_context.py), [`config.py`](../backend/app/shared/config.py), [`harness.py`](../backend/app/domains/agent/harness.py), [`test_workspace_search_and_loop_guard.py`](../tests/unit/test_workspace_search_and_loop_guard.py)

---

### L&L 7. [서브에이전트 모델 라우팅] 단순 파일 탐색용 `explorer`에도 `<think>` 추론을 일괄 적용

- **증상**: 코드 위치 찾기·기호 검색 같은 단순 위임 작업을 `explorer` 서브에이전트에 맡겨도 턴마다 긴 `<think>` 추론 토큰을 생성하며 대기 시간이 길어졌습니다.
- **잘못된 부분 (원인)**:
  - 설계·수정을 수행하는 **메인 에이전트**와 구현 결과를 검증·비평하는 **`reviewer`**에는 깊은 `<think>` 추론이 필요하지만, 파일 경로·키워드만 빠르게 수집해 요약하는 **`explorer`**까지 동일한 `Thinking` 모델 인스턴스를 공유하게 두었습니다.
- **해결 및 교훈 (L&L)**:
  - **서브에이전트 역할의 추론 난이도에 따라 Thinking 온/오프와 스텝 예산을 분리 배분해야 합니다.**
  - `ModelFactory.build(creds, disable_thinking=...)`를 도입해 `explorer`(`explorer_max_steps=35`)에는 `disable_thinking=True` 전용 경량 모델을 연결하고, 메인 에이전트와 `reviewer`(`reviewer_max_steps=40`)는 사용자의 Thinking 설정을 유지하도록 분리했습니다.
- **관련 파일**: [`model_adapter.py`](../backend/app/domains/agent/model_adapter.py), [`subagents.py`](../backend/app/domains/agent/subagents.py), [`harness.py`](../backend/app/domains/agent/harness.py)
