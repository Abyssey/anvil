"""Async Git CLI subprocess runner shared across workspace and agent contexts."""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Mapping
from pathlib import Path

logger = logging.getLogger(__name__)
_DEFAULT_GIT_TIMEOUT_S = 30.0
_DEFAULT_MAX_STDOUT_BYTES = 8 * 1024 * 1024
_MAX_STDERR_BYTES = 256 * 1024
_READ_CHUNK_BYTES = 65_536


async def _read_bounded(
    stream: asyncio.StreamReader | None, limit: int
) -> tuple[bytes, bool]:
    if stream is None:
        return b"", False
    chunks: list[bytes] = []
    total = 0
    truncated = False
    while True:
        chunk = await stream.read(_READ_CHUNK_BYTES)
        if not chunk:
            break
        remaining = limit - total
        if remaining > 0:
            chunks.append(chunk[:remaining])
            total += min(len(chunk), remaining)
        if len(chunk) > remaining:
            truncated = True
            break
    return b"".join(chunks), truncated


async def _kill_and_wait(proc: asyncio.subprocess.Process) -> None:
    if proc.returncode is None:
        with contextlib.suppress(ProcessLookupError):
            proc.kill()
    with contextlib.suppress(BaseException):
        await proc.wait()


async def run_git_checked(
    cwd: Path,
    *args: str,
    strip_output: bool = True,
    env: Mapping[str, str] | None = None,
    timeout_s: float = _DEFAULT_GIT_TIMEOUT_S,
    max_stdout_bytes: int = _DEFAULT_MAX_STDOUT_BYTES,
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
    try:
        async def _collect() -> tuple[bytes, bool, bytes]:
            (out_b, out_trunc), (err_b, _) = await asyncio.gather(
                _read_bounded(proc.stdout, max_stdout_bytes),
                _read_bounded(proc.stderr, _MAX_STDERR_BYTES),
            )
            if out_trunc and proc.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    proc.terminate()
            await proc.wait()
            return out_b, out_trunc, err_b

        stdout, out_trunc, stderr = await asyncio.wait_for(_collect(), timeout=timeout_s)
    except TimeoutError:
        await _kill_and_wait(proc)
        logger.warning(
            "git.command_timeout",
            extra={"event": "git.command_timeout", "git_args": list(args), "timeout_s": timeout_s},
        )
        return 124, "", f"git timed out after {timeout_s:.1f}s"
    except BaseException:
        await _kill_and_wait(proc)
        raise

    out = stdout.decode("utf-8", errors="replace")
    err = stderr.decode("utf-8", errors="replace").strip()
    code = 0 if out_trunc else (proc.returncode if proc.returncode is not None else 1)
    if code != 0 and err:
        info = {"event": "git.command_failed", "git_args": list(args), "stderr": err[:300]}
        logger.debug("git.command_failed", extra={**info, "returncode": code})
    return code, (out.strip() if strip_output else out), err


async def run_git(
    cwd: Path,
    *args: str,
    strip_output: bool = True,
    timeout_s: float = _DEFAULT_GIT_TIMEOUT_S,
    max_stdout_bytes: int = _DEFAULT_MAX_STDOUT_BYTES,
) -> str:
    """Run a non-interactive git command inside *cwd*, returning stdout or '' on failure."""
    code, out, _ = await run_git_checked(
        cwd,
        *args,
        strip_output=strip_output,
        timeout_s=timeout_s,
        max_stdout_bytes=max_stdout_bytes,
    )
    return out if code == 0 else ""
