"""Application entrypoint assembling the 4-slice Modular Monolith container."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from backend.app.domains.agent import (
    ArtifactStore,
    DeepAgentHarness,
    McpConfigStore,
    McpToolRuntime,
    ModelFactory,
    PromptInspector,
    SystomicRunner,
    UiQualitySettingsStore,
    artifacts_router,
    open_checkpointer,
)
from backend.app.domains.agent import router as agent_router
from backend.app.domains.sessions import SessionService, SQLiteSessionRepository
from backend.app.domains.sessions import router as sessions_router
from backend.app.domains.skills import SkillsShClient, SkillStore
from backend.app.domains.skills import router as skills_router
from backend.app.domains.workspace import (
    GitWorktreeStore,
    ProjectMemoryStore,
    ProjectService,
    SQLiteProjectRepository,
    WorkspaceInspector,
    projects_router,
)
from backend.app.domains.workspace import router as workspace_router
from backend.app.shared import http as sh_http
from backend.app.shared.config import APP_NAME, AppConfig
from backend.app.shared.dependencies import AppContainer
from backend.app.shared.errors import DomainError
from backend.app.shared.logging import configure_logging
from backend.app.shared.sqlite import SQLiteDatabase

logger = logging.getLogger(__name__)
APP_VERSION = "0.2.0"


def create_app(
    config: AppConfig | None = None, model_factory: ModelFactory | None = None
) -> FastAPI:
    dist_dir = (config or AppConfig.from_repo_root()).frontend_dist_dir
    mounted = dist_dir.is_dir()

    @asynccontextmanager
    async def lifespan(fastapi_app: FastAPI) -> AsyncIterator[None]:
        configure_logging()
        cfg = config or AppConfig.from_repo_root()
        cfg.ensure_directories()
        cfg.verify_storage_writable()
        jm = cfg.sqlite_journal_mode
        db = SQLiteDatabase(cfg.sqlite_path, journal_mode=jm)
        async with open_checkpointer(cfg.sqlite_path, journal_mode=jm, lock=db.lock) as cp:
            await db.open()
            await db.initialize()
            project_repo = SQLiteProjectRepository(db)
            session_repo = SQLiteSessionRepository(db)
            artifacts = ArtifactStore(cfg.artifacts_root)
            prompt_inspector = PromptInspector()
            factory = model_factory or ModelFactory()
            skills = SkillStore(
                bundled_dir=cfg.bundled_skills_dir, global_dir=cfg.skills_root,
                registry_client=SkillsShClient(),
                project_settings_root=cfg.memories_root / "projects",
            )
            mcp_store = McpConfigStore(
                data_dir=cfg.data_dir,
                project_settings_root=cfg.memories_root / "projects",
            )
            mcp_runtime = McpToolRuntime()
            ui_quality_store = UiQualitySettingsStore(
                project_settings_root=cfg.memories_root / "projects",
            )
            ui_quality_runner = SystomicRunner(ui_lint_dir=cfg.ui_lint_dir)
            harness = DeepAgentHarness(
                config=cfg, artifact_store=artifacts, model_factory=factory, checkpointer=cp,
                global_skills_dir=cfg.skills_root, memories_root=cfg.memories_root,
                get_disabled_skills=skills.get_disabled_skills,
                mcp_store=mcp_store,
                mcp_runtime=mcp_runtime,
                ui_quality_store=ui_quality_store,
                ui_quality_runner=ui_quality_runner,
            )

            def _assert_ws_writable(ws_path: str) -> None:
                if (owner := harness.workspace_owner(ws_path)) is not None:
                    raise DomainError(
                        "에이전트가 현재 이 워크스페이스를 수정 중입니다. "
                        "완료 후 다시 시도해주세요.",
                        status_code=409,
                        code="WORKSPACE_BUSY",
                        details={"workspace_path": ws_path, "blocking_session_id": owner},
                    )

            inspector = WorkspaceInspector(assert_workspace_writable=_assert_ws_writable)
            worktree_store = GitWorktreeStore(cfg.worktrees_root)
            projects = ProjectService(
                default_workspace_path=cfg.default_workspace_path,
                repo=project_repo,
                memory_store=ProjectMemoryStore(cfg.memories_root),
                validate_workspace=inspector.validate_workspace,
                data_dir=cfg.data_dir,
            )

            async def _resolve_project(project_id: str | None, ws_path: str | None):
                return await projects.resolve_or_create_project(
                    project_id=project_id, workspace_path=ws_path
                )

            sessions = SessionService(
                config=cfg, repo=session_repo, artifact_store=artifacts,
                workspace_inspector=inspector, harness=harness, resolve_project=_resolve_project,
                worktree_store=worktree_store,
            )
            projects.bind_session_hooks(
                on_delete_project_check=sessions.assert_project_idle,
                on_purge_project_sessions=sessions.purge_project_sessions,
            )
            await sessions.recover_interrupted_runs()
            await sessions.prune_orphaned_storage()
            fastapi_app.state.container = AppContainer(
                config=cfg,
                artifact_store=artifacts,
                workspace_inspector=inspector,
                prompt_inspector=prompt_inspector,
                model_factory=factory,
                harness=harness,
                project_service=projects,
                session_service=sessions,
                skill_store=skills,
                mcp_store=mcp_store,
                mcp_runtime=mcp_runtime,
                ui_quality_store=ui_quality_store,
                ui_quality_runner=ui_quality_runner,
            )
            logger.info("app.startup", extra={
                "event": "app.startup", "version": APP_VERSION, "data_dir": str(cfg.data_dir),
                "sqlite_path": str(cfg.sqlite_path), "sqlite_journal_mode": cfg.sqlite_journal_mode,
                "frontend_mounted": mounted,
            })
            try:
                yield
            finally:
                await db.close()
                await factory.aclose()
                logger.info("app.shutdown", extra={"event": "app.shutdown"})

    app = FastAPI(title=f"{APP_NAME} Coding Agent", version=APP_VERSION, lifespan=lifespan)
    sh_http.attach_security_middlewares(app)
    app.add_middleware(sh_http.RequestLoggingMiddleware)
    sh_http.register_exception_handlers(app)
    for r in (
        projects_router, sessions_router, workspace_router,
        agent_router, artifacts_router, skills_router,
    ):
        app.include_router(r)
    if mounted:
        app.frontend("/", directory=str(dist_dir))
    return app


app = create_app()
