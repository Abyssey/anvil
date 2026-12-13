# Anvil — Coding Agent

로컬 레포지토리를 탐색·계획·수정·검증하고 턴 단위로 안전하게 되돌릴 수 있는 로컬 우선(local-first) 코딩 에이전트 워크벤치입니다.
**FastAPI 0.165**, **LangChain DeepAgents (`0.7.41`)**, **LangGraph (`AsyncSqliteSaver`)**, **React 19 + Astryx (`0.7.17`)**, 그리고 선택적 **Rust (`PyO3`) 네이티브 가속** 기반으로 구축되었습니다.

## 문서 바로가기 (Wiki)

- **[제품 정의 및 원칙 (`PRODUCT.md`)](PRODUCT.md)** — 주 사용자, 포지셔닝, 핵심 제품 원칙 및 제약 사항
- **[프로젝트 개요 (`docs/overview.md`)](docs/overview.md)** — 학습 목표, Agent 요약, 개발 일정·로그 및 향후 확장 과제
- **[시스템 아키텍처 (`docs/architecture.md`)](docs/architecture.md)** — 4개 백엔드 + 5개 프론트엔드 수직 슬라이스 구조, 미들웨어 파이프라인, MCP·Worktree·Revert 아키텍처
- **[코딩 에이전트 구현 Review (`docs/coding-agent-study.md`)](docs/coding-agent-study.md)** — Runtime Topology, Tool Calling · Context · Subagent · Interrupt · Revert 동작 원리 및 직접 구현 범위
- **[오답노트 (`docs/lessons-learned.md`)](docs/lessons-learned.md)** — 멀티 세션 동시성 및 탐색/웹 점검 지연 해결 기록
- **[유비쿼터스 용어집 (`GLOSSARY.md`)](GLOSSARY.md)** — 도메인 핵심 개념 정의

---

## 핵심 기능

- **점진적 공개(Progressive Disclosure) 컴포저 & 권한 기반 실행**
  - 복잡한 모드 버튼을 걷어내고 컴포저 하단의 **권한 선택기(`Ask before edits` 승인 후 실행 / 확인 모달이 동반되는 `Full auto` 자율 실행)**, 통합 **`+` 액션 메뉴**, 원형 전송·중지 버튼으로 단순화
  - **`/plan`** 슬래시 명령으로 구조화 계획 모드(`ask_user` 질의 → `implementation_plan.md` → `Proceed` / `Request Changes` 승인 후 구현) 진입
  - **`@파일` 멘션 자동완성**(Rust 랭킹 가속), **`Ctrl+V`/드래그 이미지·파일 첨부**, 컨텍스트를 오염시키지 않는 사이드 질문 **`/btw`**, 대화 분기 **`/fork`**, 독립 코드 리뷰 **`/review`**, 다중 슬래시 명령(`/plan /ui-improve`) 지원
- **실행 가시성 (`AgentTrail` 워터폴 · `LiveTodoBar` · 크로스 세션 `Inbox`)**
  - `Worked for` 소요 시간 버튼, 실행 중 상단 배지, 또는 `Cmd/Ctrl+K`로 진입하는 **`AgentTrail`**에서 턴별 도구 호출·추론·서브에이전트·지연 시간을 수평 워터폴 타임라인과 지연 로드 인스펙터로 추적(`← Chat` 복귀)
  - 에이전트 작업 진행 체크리스트를 컴포저 위에 실시간 표시하는 **`LiveTodoBar`**, 좌측 사이드바 상단에서 승인 대기·완료·오류 세션을 모아 점프하는 **크로스 세션 `Inbox`** 및 브라우저 완료 알림 지원
- **우측 4탭 인스펙터 & 로컬호스트 라이브 웹 프리뷰 (`Files` · `Diff` · `Artifacts` · `Preview`)**
  - 상단 우측에서 파일 트리/편집(`Files`), Git 변경 Diff(`Diff`), 워크플로우 문서(`Artifacts` — 탭별 기본 저장 경로 자동 동기화)와 함께 **`http://localhost:<port>` / `127.0.0.1:<port>` 전용 샌드박스 `Preview` 드로어**(데스크톱 / 모바일 `390px` 뷰포트 전환, 세션 출력 내 로컬 URL 자동 감지) 제공
- **검증 피드백 루프 & 3계층 동기화 Revert**
  - 코드 수정과 테스트/린트 실행 결과를 추적해 턴별 검증 배지(`Verified` / `Checks failed`)를 표시하고, 연속 3회 실패 시 무분별한 재시도를 멈추는 **Three-Strike 규칙**과 검증 규칙 파일(`AGENTS.md`, 아키텍처 경계 테스트 등) 보호 가드 적용
  - 턴 단위 **Revert** 실행 시 SHA-256 스냅샷 기반 워크스페이스 파일 복원 + SQLite 메시지 절삭 + LangGraph 스레드 재동기화 + 프롬프트 복원을 동시에 수행하며, 스트림 중도 중단(`Stop`) 시에도 직전 변경 스냅샷을 안전하게 회수
- **성능 최적화·메모리 누수 방지 & 선택적 Rust(`PyO3`) 네이티브 가속**
  - 백엔드: POSIX 프로세스 그룹 기반 서브프로세스 정리(좀비 방지), 읽기 전용 턴 지연 체크포인트 스캔, `SQLite` `auto_vacuum=INCREMENTAL`, `O(N)` CJK 가드
  - 프론트엔드: Leading-edge + `rAF` 60Hz 스트리밍 델타 배처(`PersistedMessageList` `memo` 격리로 스트리밍 중 과거 메시지 리렌더 `0`회), Mermaid 40-엔트리 LRU 캐시, `AbortController`/Blob URL/SSE 리더 정리
  - 프로파일링 검증 핫패스 3종(**`rust/workspace-search-kernel`** `glob`/`grep`, **`rust/checkpoint-scanner`**, **`rust/mention-ranker`**)을 `#![forbid(unsafe_code)]` Rust(`PyO3`) 크레이트로 가속(미빌드 환경 및 `RUST_ANYTHING_MODE=old` 시 순수 Python 100% 자동 폴백)
- **가변 서체 & `lh`/`em` 비례 타이포그래피 시스템 (`workbench` 테마)**
  - 셀프호스팅 **`Mona Sans Variable`**(`wdth` 가변 장평 축 + 정식 italic) + **`Pretendard Variable`**(한글 `unicode-range` 서브셋) + **`Geist Mono Variable`** 페어링
  - 픽셀 하드코딩 없이 CSS `lh`/`em` 행간 비례 리듬(`14px × 1.54` 단일 앵커, 상위→하위 불렛 `1.99px` < 형제 불렛 `3.98px` < 블록 `12px` 근접 위계, `46rem` 통일 가독 폭, 한글 어절 보존 `word-break: keep-all`, 테두리 없는 뉴트럴 인라인 코드 칩)을 Astryx 네이티브 테마 레이어(`built-astryx-purity` 유지)에서 컴파일 적용
- **스킬 관리 (`GitHub URL` · 오프라인 업로드 · `skills.sh`) & 프로젝트별 토글**
  - 내장 스킬 5종(`codebase-onboarding`, `verify`, `grill-me`, `codebase-architecture`, `ui-improve`)과 **`GitHub URL` 직접 검사·일괄 설치**, `.zip`/`.skill`/`SKILL.md` 오프라인 업로드·인라인 편집, `skills.sh` 카탈로그 탐색, 프로젝트별 활성/비활성 토글(`skill-settings.json`) 및 `Cmd/Ctrl+K` 동적 스킬 인덱싱 제공
- **웹 UI 품질 자동 검증·자가 수정 (`ui-improve` + `Systomic v0.4.0` 사이드카)**
  - 내장 스킬 `ui-improve`(`metadata.guard: systomic`) 활성화 시 웹 UI 파일(`.tsx/.jsx/.css/.scss`) 변경에 한해 모노레포 인식 격리 사이드카(`tools/ui-lint/`)로 `Oxlint` + `Stylelint` `--fix`를 실행하고, 잔여 `error`가 있으면 최대 2라운드까지 자동 수정 피드백 제공(비 UI 파일 `0ms`, 프로젝트별 토글은 **`Settings → Skills`**)
- **MCP 외부 도구 연동 (`FastMCP` + `langchain.mcp`) & Git Worktree 병렬 격리**
  - `stdio`, `Streamable HTTP`, `SSE` MCP 서버의 전역/프로젝트별 등록·연결 테스트·토글 UI와 시크릿 마스킹(`••••••••`), 비읽기 전용 도구 HITL 승인 지원
  - 빈 Git 세션에서 `Local | Worktree`를 선택해 `DATA_DIR/worktrees/<session_id>/`에서 독립 개발 가능하며, 상단 브랜치 배지 옆 **Merge** 아이콘으로 `git merge-tree --write-tree` 기반 무접촉 충돌 미리보기 → 자동 커밋 → **Squash / `--no-ff` 병합** 및 정리 수행
- **정돈된 AGY 스타일 사이드바 · 무저장 자격증명 보안 & 2계층 메모리**
  - 좌측 사이드바 프로젝트 폴더별 세션 그룹, 우클릭 `ContextMenu`(`Rename` · `Pin to top` · 확인 모달 기반 `Delete`), 상단 돋보기 `Cmd/Ctrl+K` `CommandPalette`, 좌측 하단 통합 4탭 `Settings` 모달(`LLM · Skills · MCP · Memory`)과 라이트/다크 전환 버튼 배치
  - API 키는 브라우저(`localStorage`)에만 보관하고 요청 헤더(`X-LLM-*`)로만 전달하며, 서버 DB·체크포인트·로그(`SecretRedactionFilter`)에 평문 저장하지 않음; 세션 단기 기억(`/artifacts/`)과 프로젝트 장기 기억(`/memories/project/AGENTS.md`, 레포지토리 `/AGENTS.md`) 분리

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

> **(선택) 웹 UI 품질 자동 검증(`ui-improve` / `Systomic` 가드)** 기능을 사용하려면 격리된 사이드카 의존성을 한 번만 설치하세요:
> ```bash
> (cd tools/ui-lint && npm install)
> ```
>
> **(선택) Rust(`PyO3`) 네이티브 가속**을 활성화하려면 `rust/` 하위 3개 크레이트를 `.venv`에 설치하세요(미설치 시 순수 Python 구현으로 자동 동작):
> ```bash
> for crate in rust/workspace-search-kernel rust/checkpoint-scanner rust/mention-ranker; do
>   (cd "$crate" && ../../.venv/bin/maturin develop --release)
> done
> ```

### 2. 환경변수

스토리지 경로와 SQLite 저널 모드는 **환경변수로만** 설정하며(웹 UI 노출 없음), 대화 DB(`SQLiteSessionRepository`)와 LangGraph 체크포인터(`AsyncSqliteSaver`) 양쪽에 동일하게 적용됩니다. 지정 경로에 쓰기 권한이 없거나 접근에 실패하면 서버 기동이 즉시 중단됩니다.

| 환경변수 | 기본값 | 설명 |
| :--- | :--- | :--- |
| `DATA_DIR` | `<repo_root>/.data` | SQLite DB·체크포인트·아티팩트·워크트리 저장 경로 (공유 볼륨 절대 경로 지정 가능) |
| `SQLITE_JOURNAL_MODE` | `WAL` | 로컬 디스크는 `WAL`, 네트워크 공유 볼륨(단일 프로세스)은 `DELETE` 권장 |
| `RUST_ANYTHING_MODE` | *(미설정 = Rust 우선)* | `old` 설정 시 Rust 네이티브 확장을 비활성화하고 순수 Python 폴백 강제 |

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
