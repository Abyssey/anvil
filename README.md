# Anvil — Coding Agent

로컬 레포지토리를 탐색·계획·수정·검증하고 턴 단위로 안전하게 되돌릴 수 있는 코딩 에이전트입니다.
**FastAPI 0.165**, **LangChain DeepAgents (`0.7.41`)**, **LangGraph (`AsyncSqliteSaver`)**, **React 19 + Astryx (`0.7.17`)** 기반으로 구축되었습니다.

## 문서 바로가기 (Wiki)

- **[프로젝트 개요 (`docs/overview.md`)](docs/overview.md)** — 학습 목표, Agent 요약, 개발 일정·로그 및 향후 확장 과제
- **[시스템 아키텍처 (`docs/architecture.md`)](docs/architecture.md)** — 4개 백엔드 + 5개 프론트엔드 수직 슬라이스 구조, 미들웨어 파이프라인, MCP·Worktree·Revert 아키텍처
- **[코딩 에이전트 구현 Review (`docs/coding-agent-study.md`)](docs/coding-agent-study.md)** — Runtime Topology, Tool Calling · Context · Subagent · Interrupt · Revert 동작 원리 및 직접 구현 범위
- **[오답노트 (`docs/lessons-learned.md`)](docs/lessons-learned.md)** — 멀티 세션 동시성 및 탐색/웹 점검 지연 해결 기록
- **[유비쿼터스 용어집 (`GLOSSARY.md`)](GLOSSARY.md)** — 도메인 핵심 개념 정의

---

## 핵심 기능

- **3단계 실행 모드 (`Ask` / `Plan` / `Auto`)**
  - **`Ask`**: 파일 수정·셸 실행이 차단된 읽기 전용 병렬 탐색 모드(`ls`, `glob`, `grep`, `read_file`, 읽기 전용 MCP 도구, `explorer` 서브에이전트)로 빠른 코드베이스 분석 및 `walkthrough.md` 생성
  - **`Plan`**: 요구사항이 모호하면 선택지 질문(`ask_user`)으로 먼저 확인한 뒤 `implementation_plan.md`를 작성하고, 사용자 승인(`Proceed` / `Request Changes`) 후 구현 및 검증 진행
  - **`Auto`**: 탐색부터 수정·검증까지 자율 수행하되, 파괴적 명령(`rm`, `git push`, `git reset --hard` 등), 쓰기성 MCP 도구 호출, 검증 규칙 파일(`AGENTS.md`, 아키텍처 경계 테스트 등) 수정은 반드시 사용자 승인을 거침
- **검증 피드백 루프 & 3계층 동기화 Revert**
  - 코드 수정과 테스트/린트 실행 결과를 추적해 턴별 검증 배지(`Verified` / `Checks failed`)를 표시하고, 연속 3회 실패 시 무분별한 재시도를 멈추는 **Three-Strike 규칙** 적용
  - 턴 단위 **Revert** 실행 시 SHA-256 스냅샷 기반 워크스페이스 파일 복원 + SQLite 메시지 절삭 + LangGraph 스레드 재동기화 + 프롬프트 복원을 동시에 수행하며, 스트림 중도 중단(`Stop`) 시에도 직전 변경 스냅샷을 안전하게 회수
- **스킬 관리 (`GitHub URL` · 오프라인 업로드 · `skills.sh`) & 프로젝트별 토글**
  - 내장 스킬 5종(`codebase-onboarding`, `verify`, `grill-me`, `codebase-architecture`, `ui-improve`)과 **`GitHub URL` 직접 검사·일괄 설치**, `.zip`/`.skill`/`SKILL.md` 오프라인 업로드·인라인 편집, `skills.sh` 카탈로그 탐색을 지원하며 프로젝트별 활성/비활성 토글(`skill-settings.json`) 및 `Cmd/Ctrl+K` 동적 스킬 인덱싱 제공
- **MCP 외부 도구 연동 (`FastMCP` + `langchain.mcp`)**
  - `stdio`, `Streamable HTTP`, `SSE` MCP 서버의 전역/프로젝트별 등록·연결 테스트·토글 UI와 시크릿 마스킹(`••••••••`) 지원 (`Ask`는 읽기 전용 도구만 노출, `Plan`/`Auto`는 비읽기 전용 도구 호출 시 HITL 승인)
- **Git Worktree 병렬 격리 & 무접촉 병합**
  - 빈 Git 세션에서 `Local | Worktree`를 선택해 `DATA_DIR/worktrees/<session_id>/`에서 독립 개발 가능하며, 상단 브랜치 배지 옆 **아이콘 전용 Merge** 버튼으로 `git merge-tree --write-tree` 기반 무접촉 충돌 미리보기 → 자동 커밋 → **Squash / `--no-ff` 병합** 및 정리 수행
- **정돈된 AGY 스타일 워크벤치 · 검색(`Cmd/Ctrl+K`) · 점진적 `Trail`**
  - 좌측 사이드바에서 프로젝트 폴더별 세션 그룹, 우클릭 `ContextMenu`(`Rename` · `Pin to top` · 확인 모달 기반 `Delete`), 상단 돋보기 `Cmd/Ctrl+K` `CommandPalette`(`git grep` 워크스페이스 파일/코드·활성 스킬 검색 + 세션 점프), 좌측 하단 통합 4탭 `Settings` 모달(`LLM · Skills · MCP · Memory`), 컴포저 `/` 토글 버튼 및 다중 슬래시(`/plan /ui-improve`) 자동완성 제공
  - 상단 헤더에는 우측 인스펙터(`Files` · `Diff` · `Artifacts` — 탭별 기본 저장 경로 자동 동기화), 라이트/다크 전환 버튼, Markdown 내보내기(`.md`) 아이콘만 두고, `Trail`(`AgentTrail` DAG 인스펙터)은 `Worked for` 소요 시간 버튼, 실행 중 상단 상태 배지, `Cmd/Ctrl+K` 명령 팔레트로 점진적으로 진입(`← Chat` 복귀)
- **웹 UI 품질 자동 검증·자가 수정 (`ui-improve` 기본 활성 스킬 + `Systomic v0.4.0` 사이드카)**
  - 내장 스킬 `ui-improve`(`metadata.guard: systomic`)가 기본 활성화되어 코딩 실행(`Plan` 승인 후 / `Auto` 모드) 중 웹 UI 파일(`.tsx/.jsx/.css/.scss`)을 생성·수정할 때만 모노레포 인식 격리 사이드카(`tools/ui-lint/`)로 `Oxlint` + `Stylelint` `--fix`를 자동 실행 (비 UI 파일 `0ms`, 프로젝트별 끄기는 기존 **`Settings → Skills`** 에서 `ui-improve` 토글)
  - 수정 직후 `ToolMessage` 진단 피드백을 전달하고 턴 종료 시 잔여 `error`가 있으면 최대 2라운드까지 자동 수정을 재요청하며, 타깃 레포/서브패키지에 자체 `systomic` 설정이 있으면 우선 사용
- **무저장 자격증명 보안 & 2계층 메모리**
  - API 키는 브라우저(`localStorage`)에만 보관하고 요청 헤더(`X-LLM-*`)로만 전달하며, 서버 DB·체크포인트·로그(`SecretRedactionFilter`)에 평문 저장하지 않음
  - 세션 단기 기억(`/artifacts/`)과 프로젝트 장기 기억(`/memories/project/AGENTS.md`, 레포지토리 `/AGENTS.md`) 분리

---

## 빠른 시작 (Linux / WSL2)

> WSL2 비대화형 셸에서 Linux용 Node/npm을 사용하려면 `~/.local/bin`을 `PATH` 앞에 추가하세요:
> ```bash
> export PATH="$HOME/.local/bin:$PATH"
> ```

### 1. 프론트엔드 빌드 및 통합 서버 실행

```bash
export PATH="$HOME/.local/bin:$PATH"
cd frontend && npm install && npm run build && cd ..
.venv/bin/fastapi run backend/app/main.py --port 8000
```

브라우저에서 `http://localhost:8000`에 접속합니다. FastAPI 0.165가 `/api/*` 엔드포인트와 빌드된 프론트엔드(`app.frontend()`)를 단일 프로세스로 서빙하며, 기본값으로 런타임 데이터는 `.data/sessions.db`(`WAL` 저널 모드) 아래에 격리 저장됩니다.

> (선택) **웹 UI 품질 자동 검증(`ui-improve` / `Systomic` 가드)** 기능을 사용하려면 격리된 사이드카 의존성을 한 번만 설치하세요:
> ```bash
> (cd tools/ui-lint && npm install)
> ```

### 2. 스토리지 환경변수

스토리지 경로와 SQLite 저널 모드는 **환경변수로만** 설정하며(웹 UI 노출 없음), 대화 DB(`SQLiteSessionRepository`)와 LangGraph 체크포인터(`AsyncSqliteSaver`) 양쪽에 동일하게 적용됩니다. 지정 경로에 쓰기 권한이 없거나 접근에 실패하면 서버 기동이 즉시 중단됩니다.

| 환경변수 | 기본값 (로컬 디스크) | 네트워크 공유 볼륨 (단일 프로세스) |
| :--- | :--- | :--- |
| `DATA_DIR` | `<repo_root>/.data` | 공유 볼륨 절대 경로 (예: `/mnt/shared/agent-data`) |
| `SQLITE_JOURNAL_MODE` | `WAL` | `DELETE` |

```bash
# 공유 볼륨 마운트 실행 예시
DATA_DIR=/mnt/shared/agent-data SQLITE_JOURNAL_MODE=DELETE \
  .venv/bin/fastapi run backend/app/main.py --port 8000
```

### 3. LLM 엔드포인트 및 워크벤치 설정

좌측 하단의 **Settings** 버튼(또는 초기 안내 배너의 **Open Settings**)을 눌러 **LLM · Skills · MCP · Memory** 통합 설정 모달의 **LLM** 탭에 OpenAI 호환 엔드포인트 정보를 입력합니다:
- **Endpoint URL**: 예) `http://localhost:8001/v1` 등 OpenAI 호환 서버 URL
- **Model ID**: 사용 중인 엔드포인트가 서빙하는 모델 ID
- **API Key**: 발급받은 API 키 (브라우저에만 저장되며 `X-LLM-Api-Key` 헤더로 전달)
- **Enable Thinking**: 추론 트레이스(`reasoning_content` / `<think>`) 스트리밍 사용 여부
- **Context Window (tokens)**: 선택 사항 — 컨텍스트 미터 및 85% 자동 압축 기준 상한

---

## 검증 명령어 (CI: `.github/workflows/ci.yml`)

```bash
# 백엔드 단위·불변식·통합 테스트 및 4-슬라이스 AST 경계 검증 (오프라인 결정론적 실행)
.venv/bin/pytest -q

# 백엔드 린트
.venv/bin/ruff check backend tests

# 프론트엔드 타입체크, 테스트, 프로덕션 빌드 및 Astryx 감사
export PATH="$HOME/.local/bin:$PATH" && cd frontend && npm run typecheck && npm test -- --run --maxWorkers=2 && npm run build && npx astryx doctor --built .
```
