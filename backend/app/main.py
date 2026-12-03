"""Application entrypoint assembling the 6-domain Modular Monolith container."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from backend.app.domains.agent.harness import DeepAgentHarness, open_checkpointer
from backend.app.domains.agent.model_adapter import ModelFactory
from backend.app.domains.agent.prompt_inspector import PromptInspector
from backend.app.domains.agent.router import router as agent_router
from backend.app.domains.artifacts.router import router as artifacts_router
from backend.app.domains.artifacts.store import ArtifactStore
from backend.app.domains.projects.memory_store import ProjectMemoryStore
from backend.app.domains.projects.repository import SQLiteProjectRepository
from backend.app.domains.projects.router import router as projects_router
from backend.app.domains.projects.service import ProjectService, WorkspaceGitMeta
from backend.app.domains.sessions.repository import SQLiteSessionRepository
from backend.app.domains.sessions.router import router as sessions_router
from backend.app.domains.sessions.service import SessionService
from backend.app.domains.skills.registry_client import SkillsShClient
from backend.app.domains.skills.router import router as skills_router
from backend.app.domains.skills.store import SkillStore
from backend.app.domains.workspace.inspector import WorkspaceInspector
from backend.app.domains.workspace.router import router as workspace_router
from backend.app.shared import http as sh_http
from backend.app.shared.config import APP_NAME, AppConfig
from backend.app.shared.dependencies import AppContainer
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
        async with open_checkpointer(cfg.sqlite_path, journal_mode=jm) as cp:
            db = SQLiteDatabase(cfg.sqlite_path, journal_mode=jm)
            await db.open()
            await db.initialize()
            project_repo = SQLiteProjectRepository(db)
            session_repo = SQLiteSessionRepository(db)
            artifacts = ArtifactStore(cfg.artifacts_root)
            inspector = WorkspaceInspector()
            prompt_inspector = PromptInspector()
            factory = model_factory or ModelFactory()
            skills = SkillStore(
                bundled_dir=cfg.bundled_skills_dir, global_dir=cfg.skills_root,
                registry_client=SkillsShClient(),
            )
            harness = DeepAgentHarness(
                config=cfg, artifact_store=artifacts, model_factory=factory, checkpointer=cp,
                global_skills_dir=cfg.skills_root, memories_root=cfg.memories_root,
            )

            async def _validate_ws_meta(path: str) -> WorkspaceGitMeta:
                info = await inspector.validate_workspace(path)
                return WorkspaceGitMeta(
                    path=info.path, name=info.name, is_git_repo=info.is_git_repo, branch=info.branch
                )

            async def _on_delete_check(_pid: str) -> None:
                await sessions.assert_project_idle(_pid)

            async def _on_purge_session(sid: str) -> None:
                await sessions.purge_session_storage(sid)

            projects = ProjectService(
                default_workspace_path=cfg.default_workspace_path,
                repo=project_repo,
                memory_store=ProjectMemoryStore(cfg.memories_root),
                validate_workspace=_validate_ws_meta,
                data_dir=cfg.data_dir,
                on_delete_project_check=_on_delete_check,
                on_purge_session=_on_purge_session,
            )

            async def _resolve_project(project_id: str | None, ws_path: str | None):
                return await projects.resolve_or_create_project(
                    project_id=project_id, workspace_path=ws_path
                )

            sessions = SessionService(
                config=cfg, repo=session_repo, artifact_store=artifacts,
                workspace_inspector=inspector, harness=harness, resolve_project=_resolve_project,
            )
            await sessions.recover_interrupted_runs()
            fastapi_app.state.container = AppContainer(
                config=cfg, db=db, project_repo=project_repo, session_repo=session_repo,
                artifact_store=artifacts, workspace_inspector=inspector,
                prompt_inspector=prompt_inspector, model_factory=factory, harness=harness,
                project_service=projects, session_service=sessions, skill_store=skills,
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
