"""Async Git CLI subprocess runner shared across workspace and agent contexts."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Mapping
from pathlib import Path

logger = logging.getLogger(__name__)


async def run_git_checked(
    cwd: Path,
    *args: str,
    strip_output: bool = True,
    env: Mapping[str, str] | None = None,
) -> tuple[int, str, str]:
    """Run non-interactive git in *cwd* returning ``(returncode, stdout, stderr)``."""
    proc = await asyncio.create_subprocess_exec(
        "git",
        *args,
        cwd=str(cwd),
        env=dict(env) if env is not None else None,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    stdout, stderr = await proc.communicate()
    out = stdout.decode("utf-8", errors="replace")
    err = stderr.decode("utf-8", errors="replace").strip()
    code = proc.returncode if proc.returncode is not None else 1
    if code != 0 and err:
        info = {"event": "git.command_failed", "git_args": list(args), "stderr": err[:300]}
        logger.debug("git.command_failed", extra={**info, "returncode": code})
    return code, (out.strip() if strip_output else out), err


async def run_git(cwd: Path, *args: str, strip_output: bool = True) -> str:
    """Run a non-interactive git command inside *cwd*, returning stdout or '' on failure."""
    code, out, _ = await run_git_checked(cwd, *args, strip_output=strip_output)
    return out if code == 0 else ""
