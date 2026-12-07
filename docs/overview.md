# 코딩 에이전트 프로젝트 개요 (`Anvil`)

> 상세 내부 구조, 컨텍스트 압축 전략, 실행 루프 원리는 **[코딩 에이전트 구현 Review (`docs/coding-agent-study.md`)](coding-agent-study.md)**와 **[시스템 아키텍처 (`docs/architecture.md`)](architecture.md)**를, 장애 원인 및 엔지니어링 오답노트는 **[Lessons Learned (`docs/lessons-learned.md`)](lessons-learned.md)**를 참고하세요.

1. **학습 목표**
   - 일반 챗봇·RAG와 달리 파일을 직접 수정하고 프로세스를 실행하는 자율 에이전트의 핵심 구조 체득
   - 대규모 코드베이스를 최소 토큰으로 다루는 Context Engineering(`Progressive Disclosure` · `Prefix Cache` · `Subagent` 격리 · **5단계 컨텍스트 압축**) 실습
   - 부분 치환(`edit_file`) 및 자가 교정 피드백 중심의 도구(`ACI`) 설계와 실행 중 인터럽트(`Suspend / Resume`) · 동기화 `Revert` 구현

2. **Agent 간략 설명**
   - 로컬 Git 저장소를 대상으로 자연어 지시를 받아 코드 탐색·수정·테스트 검증·리뷰까지 수행하는 웹 기반 코딩 에이전트 (`Anvil`)
   - **input**: 버그 수정, 기능 추가, 리팩토링, 코드베이스 구조 분석 요청 및 `/` 슬래시 명령(`/compact`, `/plan`, `/grill-me`, 스킬 호출)
   - **output**: 실시간 응답 및 `Trail` 실행 DAG, Git `Diff`, 구현 계획서(`implementation_plan.md`), 작업 목록(`task.md`), 작업/검증 요약(`walkthrough.md`), 파일/아티팩트 다운로드
   - **주요 특징**:
     - **작업 성격에 따른 `Ask` · `Plan` · `Auto` 모드 분리**: `cd` 및 가역 명령은 자동 허용하고 비가역·파괴적 명령과 비읽기 전용 MCP 도구만 승인 요청
     - **스킬 관리(`GitHub URL` · 오프라인 업로드 · `skills.sh`) & 프로젝트별 토글**: `GitHub URL` 단독 검사·다중 스킬 일괄 설치, `.zip`/`.skill`/`SKILL.md` 오프라인 업로드·인라인 편집, 프로젝트별 Enable/Disable `<Switch>`(비활성 스킬은 시스템 프롬프트·`/skills/`·`/` 메뉴에서 완전 차단)
     - **MCP 외부 도구 연동 (`FastMCP` + `langchain.mcp`)**: `stdio`/`Streamable HTTP`/`SSE` 서버 등록·테스트·시크릿 마스킹(`Ask` 읽기 전용 필터링, `Plan`/`Auto` 쓰기 도구 HITL 승인)
     - **Git Worktree 병렬 격리 & 무접촉 병합**: `Local | Worktree` 세션 선택, 아이콘 전용 Merge 버튼으로 `git merge-tree --write-tree` 충돌 미리보기 → 자동 커밋 → **Squash / `--no-ff` 병합** 및 워크트리 정리
     - **AGY 스타일 워크벤치 · `Cmd/Ctrl+K` 검색 · Markdown 내보내기**: 프로젝트 폴더 그룹·우클릭 `ContextMenu`(`Rename` · `Pin to top` · 확인 모달 기반 `Delete`), `git grep` 워크스페이스 검색, 통합 4탭 `Settings` 모달(`LLM · Skills · MCP · Memory`), 우측 상단 라이트/다크 전환, GFM `.md` 내보내기 및 `Worked for` / 상태 배지 기반 점진적 `Trail` 진입
     - **가상 루트 `/`·`/artifacts/` 3대 문서 분리 & 버전 관리**: `/`를 활성 워크스페이스로 명확히 분리하고 `/artifacts/`는 3대 워크플로 문서(`implementation_plan.md`, `task.md`, `walkthrough.md`)만 허용, Plan 버전 히스토리(`v1..vN`) 전환 및 Walkthrough 멀티턴 누적 지원
     - 실시간 **컨텍스트 윈도우 점유율 미터**(`Context %` · `ProgressBar`), `deepagents` 85% 자동 요약 압축, 사용자 수동 `/compact [focus]` 요약 압축 지원
     - 채팅 입력창 **`/` 슬래시 커맨드 메뉴** (`/compact`, `/plan`, `/grill-me` 내장 스킬, 현재 프로젝트에 활성화된 `SKILL.md` 목록 필터링 및 키보드 선택)
     - 실행 중 후속 지시 대기열(`Queue`, 좁은 화면 반응형 레이아웃 지원) 및 실시간 방향 전환(`Mid-Run Steering`) 지원
     - 읽기 전용 서브에이전트(`explorer` · `reviewer`)를 통한 문맥 오염 방지 및 객관적 코드 검토
     - 테스트 연속 실패 제한(`3-Strike`), 검증 규칙 파일 보호, 파일·대화 DB·LangGraph 체크포인터를 함께 되돌리는 턴 단위 `Revert`
     - 우측 인스펙터 드로어(`Files`, `Diff`, `Artifacts`)에서 파일/폴더 생성·인라인 편집·이동/이름변경·삭제 CRUD, Git `Diff` 자동 동기화 및 안전한 파일/문서 다운로드 지원

3. **개발 일정**
   - **10월 말**: 학습 목표 수립, 최근 코딩 에이전트 내부 구조 조사 및 FastAPI · LangGraph 기본 환경 세팅
   - **11월 초**: 파일 탐색·부분 치환(`edit_file`)·셸 실행 백엔드 구성 및 실시간 SSE 스트리밍 루프 구현
   - **11월 중**: 실행 모드(`Ask` · `Plan` · `Auto`) 분리, HITL 인터럽트(`ask_user` · 위험 명령 승인), `SKILL.md` 및 프로젝트 메모리 구현
   - **11월 말 ~ 12월 초**: Subagent 격리, 동기화 `Revert`, `Queue` · `Steer` 조율, **4개 백엔드 + 5개 프론트엔드 수직 슬라이스 정립**, 로드맵 Track 1~5(`Worktree 병합`, `GitHub URL` 스킬 설치, `MCP` 연동, `Cmd/Ctrl+K` 검색·Markdown 내보내기·번들 최적화) 및 AGY 스타일 워크벤치 UI 완성

4. **개발 로그**
   - **(10/22)** 개발 환경 세팅, 코딩 에이전트 컨텍스트·도구 설계 조사 및 기본 FastAPI 서버 생성
   - **(10/26)** 프로젝트·세션 SQLite 스키마 작성 및 OpenAI 호환 LLM 연동 · SSE 스트리밍 기본 루프 구현
   - **(10/29)** 로컬 파일 탐색(`ls` · `glob` · `grep` · `read_file`) · 부분 치환(`edit_file`) 및 가상 경로(`VirtualWorkspaceRouter`) 연결
   - **(11/3)** `Ask` · `Plan` · `Auto` 실행 모드 분리, `ShellGuard` 및 LangGraph `interrupt()` 기반 승인·질문(`ask_user`) 추가
   - **(11/6)** Astryx 기반 채팅 UI 연동, Prompt Prefix Cache 정렬 및 `AGENTS.md` · `SKILL.md`(`skills.sh`) 지연 로딩 적용
   - **(11/9)** 테스트 자동 검증 루프(`3-Strike`) 및 SHA-256 스냅샷·대화 DB·체크포인터 동기화 `Revert` 구현
   - **(11/19)** 백엔드 도메인(DDD) 레이어 분리 및 AST 경계 테스트 작성, Mermaid 다이어그램 줌 뷰어 보완
   - **(11/23)** 읽기 전용 Subagent(`explorer` · `reviewer`) 분리, 실행 중 `Queue` · `Steer` 개입, 대형 스킬 레포 추출, 위험 동작 모달 보완
   - **(11/30 ~ 12/03)**
     - 백엔드 **6개 Bounded Context(`projects`, `workspace`, `sessions`, `agent`, `artifacts`, `skills`)** + 프론트엔드 **Bulletproof React v2(`shared` → `features` → `app`)** · Zustand v5 분할 및 양측 AST 아키텍처 경계 테스트 확립
     - `Chat | Trail` 실행 DAG 뷰 및 노드 입출력·시스템 프롬프트 인스펙터, `Diff` · `Walkthrough` 자동 생성, `Files`/`Diff`/`Artifacts` 다운로드, 좁은 화면 반응형 `Queued` 드로어 구현
     - **컨텍스트 점유율 미터(`Context %`)**, 모델 `profile["max_input_tokens"]` 기반 85% 자동 요약 압축, **`/compact [focus]` 수동 압축**, **`/` 슬래시 커맨드 팝업(`/compact`, `/plan`, `/grill-me`)** 및 내장 `grill-me` 스킬 구현
     - **프로젝트 삭제 시 선택적 디스크/NAS 실제 폴더 영구 삭제**(`?delete_workspace=true`, 보호 경로·심볼릭 링크·중첩 프로젝트 가드 포함) 구현
     - **멀티 세션 병렬 스트리밍 격리 & 탐색/웹 점검 속도 최적화**: 세션별 `AbortController`/`streamingBySession` 분리, `SQLiteDatabase.lock` 공유, `PrunedFilesystemBackend`(17종 무시 디렉터리 제외), 2단계 `<workspace_layout>` Repo Map, `LoopGuardMiddleware`, `explorer` `disable_thinking=True` 적용 및 Claude Code·Codex·Antigravity 2026 동시성 패턴(**도구 호출 단위 30초 지연 쓰기 리스 + 엄격한 `Read-before-Edit` + `ShellGuard.is_read_only_command` + `Local | Worktree` 세션 격리**) 도입, [Lessons Learned](lessons-learned.md) 정리
   - **(12/05)**
     - **오프라인 스킬 업로드·인라인 편집 & Antigravity 스타일 토글**: `upload_parser.py` 및 `/api/skills/upload`·`PUT /api/skills/installed/{scope}/{name}`·`PATCH /api/skills/state` 구현, 레거시 Pin UI 제거 및 프로젝트별 `skill-settings.json` 기반 비활성 스킬 완전 격리
     - **경로 경계 명확화 & Plan/Walkthrough 고도화**: `/` = Active Workspace Path 명시, `VirtualWorkspaceRouter` · `ArtifactWorkflowMiddleware` `/artifacts/` 3대 문서 전용 가드(`implementation_plan.md`, `task.md`, `walkthrough.md`), Plan 버전 스냅샷(`v1..vN`) 및 Walkthrough 턴별 섹션 누적
     - **`ShellGuard` 비가역·파괴적 명령 중심 정제**: `cd` · `mkdir` · 가역 `git` 명령 등 자동 허용, 삭제(`rm`/`rmdir`)·`git push`/`reset --hard`/`clean` 등 비가역 명령 및 거버넌스 파일만 HITL 승인 유지
   - **(12/06 ~ 12/08)**
     - **아키텍처 4+5 수직 슬라이스 통합 & 백엔드/스토어 하드닝**: 백엔드 `workspace` · `skills` · `agent` · `sessions` 4슬라이스 + 프론트엔드 `workspace` · `skills` · `agent` · `sessions` · `trail` 5슬라이스 재정렬, `AgentGraphCache` · `WorkspaceSearch` 캐시 상한 및 고아 체크포인트 자동 GC, 프론트엔드 청크 지연 분할
     - **Worktree 무접촉 충돌 미리보기·병합 & GitHub URL 스킬 인스톨러**: `git merge-tree --write-tree` + Squash/`--no-ff` 병합 다이얼로그(`WorktreeMergeDialog`), 모델 종속 기본값 제거(완전 모델 중립), `GitHub URL` 레포 직접 검사·선택 일괄 설치 구현
     - **MCP 서버 연동 · `Cmd/Ctrl+K` 워크스페이스 검색 · Markdown 내보내기 · 번들/CI 최적화**: `FastMCP` + `langchain.mcp` 기반 전역/프로젝트 MCP 서버 관리·시크릿 마스킹·HITL 승인, Astryx `<CommandPalette>` + `git grep` 검색, GFM `.md` 내보내기, Rollup 초기 JS 번들 감량(`-11.2%` gzip) 및 `.github/workflows/ci.yml` 추가
     - **AGY 스타일 UI 개편 & 이름변경/고정**: 프로젝트 폴더 단위 그룹화 및 우클릭 형제 `ContextMenu`(`Rename` · `Pin to top` · 안전 삭제), SQLite `is_pinned` 영속화, 상단 헤더 단순화(아이콘 전용 Merge·우상단 테마 토글·`[Chat | Trail]` 제거 후 점진적 `Trail` 진입), 하단 통합 4탭 `Settings` 모달(`LLM · Skills · MCP · Memory`) 구축

5. **향후 확장 과제**
   - ~~초장기 세션을 위한 자동/수동 문맥 압축 (`Context Compaction`)~~ → *(12/03 구현 완료: 85% 자동 요약 + `/compact [focus]` 수동 압축 및 LangGraph 체크포인터 초기화)*
   - ~~**Git Worktree 기반 병렬 에이전트 세션 격리**~~ → *(12/03 구현 완료, 12/07 무접촉 충돌 미리보기 및 Squash/`--no-ff` 병합 워크플로 완성)*
   - **병합 충돌 대화형 해결 & 컨테이너 샌드박스 격리**: Worktree 병합 충돌 발생 시 에이전트 보조 해결 플로우 및 Docker/컨테이너 기반 셸 샌드박스 옵션 확장 검토
