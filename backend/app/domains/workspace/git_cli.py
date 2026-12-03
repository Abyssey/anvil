"""Async Git CLI subprocess runner for the workspace domain."""

from __future__ import annotations

import asyncio
import logging
from pathlib import Path

logger = logging.getLogger(__name__)


async def run_git(cwd: Path, *args: str, strip_output: bool = True) -> str:
    """Run a non-interactive git command inside *cwd*, returning stdout or '' on failure."""
    proc = await asyncio.create_subprocess_exec(
        "git", *args, cwd=str(cwd), stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
    )
    stdout, stderr = await proc.communicate()
    if proc.returncode != 0:
        if err := stderr.decode("utf-8", errors="replace").strip():
            info = {"event": "git.command_failed", "git_args": list(args), "stderr": err[:300]}
            logger.debug("git.command_failed", extra={**info, "returncode": proc.returncode})
        return ""
    decoded = stdout.decode("utf-8", errors="replace")
    return decoded.strip() if strip_output else decoded
