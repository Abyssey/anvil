from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from backend.app.domains.agent.harness import DeepAgentHarness, open_checkpointer
from backend.app.domains.agent.model_adapter import ModelFactory
from backend.app.domains.agent.router import router as workspace_router
from backend.app.domains.agent.workspace import WorkspaceInspector
from backend.app.domains.artifacts.router import router as artifacts_router
from backend.app.domains.artifacts.store import ArtifactStore
from backend.app.domains.sessions import repository as s_repo
from backend.app.domains.sessions import router as sess_routes
from backend.app.domains.sessions.service import SessionService
from backend.app.domains.skills.registry_client import SkillsShClient
from backend.app.domains.skills.router import router as skills_router
from backend.app.domains.skills.store import SkillStore
from backend.app.shared import http as sh_http
from backend.app.shared.config import APP_NAME, AppConfig
from backend.app.shared.dependencies import AppContainer
from backend.app.shared.logging import configure_logging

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
            repo = s_repo.SQLiteSessionRepository(cfg.sqlite_path, journal_mode=jm)
            await repo.open()
            await repo.initialize()
            artifacts, inspector = ArtifactStore(cfg.artifacts_root), WorkspaceInspector()
            factory = model_factory or ModelFactory()
            skills = SkillStore(
                bundled_dir=cfg.bundled_skills_dir, global_dir=cfg.skills_root,
                registry_client=SkillsShClient(),
            )
            harness = DeepAgentHarness(
                config=cfg, artifact_store=artifacts, model_factory=factory, checkpointer=cp,
                global_skills_dir=cfg.skills_root, memories_root=cfg.memories_root,
            )
            sessions = SessionService(
                config=cfg, repo=repo, artifact_store=artifacts,
                workspace_inspector=inspector, harness=harness,
            )
            await sessions.recover_interrupted_runs()
            fastapi_app.state.container = AppContainer(
                cfg, repo, artifacts, inspector, factory, harness, sessions, skills
            )
            logger.info("app.startup", extra={
                "event": "app.startup", "version": APP_VERSION, "data_dir": str(cfg.data_dir),
                "sqlite_path": str(cfg.sqlite_path), "sqlite_journal_mode": cfg.sqlite_journal_mode,
                "frontend_mounted": mounted,
            })
            try:
                yield
            finally:
                await repo.close()
                await factory.aclose()
                logger.info("app.shutdown", extra={"event": "app.shutdown"})
    app = FastAPI(title=f"{APP_NAME} Coding Agent", version=APP_VERSION, lifespan=lifespan)
    sh_http.attach_security_middlewares(app)
    app.add_middleware(sh_http.RequestLoggingMiddleware)
    sh_http.register_exception_handlers(app)
    routers = (
        sess_routes.projects_router, sess_routes.router,
        artifacts_router, workspace_router, skills_router,
    )
    for r in routers:
        app.include_router(r)
    if mounted:
        app.frontend("/", directory=str(dist_dir))
    return app

app = create_app()
