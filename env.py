"""Single-rollout, local-only HUD smoke environment."""

import asyncio
import contextlib
import hmac
import os
import re
import secrets
from dataclasses import dataclass

from fastmcp import FastMCP
from hud import Environment, Grade
from hud.capabilities import Capability

HOST = "127.0.0.1"
PORT = int(os.environ.get("VOICEOPSBENCH_SMOKE_MCP_PORT", "18040"))
if not 1024 <= PORT <= 65535:
    raise ValueError("VOICEOPSBENCH_SMOKE_MCP_PORT must be between 1024 and 65535")

env = Environment(name="voiceopsbench-lifecycle-smoke", version="0.1.0")
mcp = FastMCP(name="VoiceOpsBench lifecycle smoke")
_mcp_task: asyncio.Task[None] | None = None


@dataclass
class Probe:
    reference: str
    acknowledged: bool = False


_active: Probe | None = None


@mcp.tool
def acknowledge_probe(reference: str) -> dict[str, bool]:
    """Acknowledge the synthetic probe referenced in the active task."""
    if len(reference) != 32 or re.fullmatch(r"[a-f0-9]{32}", reference) is None:
        return {"acknowledged": False}
    if _active is None or not hmac.compare_digest(_active.reference, reference):
        return {"acknowledged": False}
    _active.acknowledged = True
    return {"acknowledged": True}


@env.initialize
async def start_capability() -> None:
    global _mcp_task
    _mcp_task = asyncio.create_task(mcp.run_async(transport="http", host=HOST, port=PORT))
    try:
        async with asyncio.timeout(10):
            while True:
                if _mcp_task.done():
                    await _mcp_task
                    raise RuntimeError("The MCP server ended before it became ready.")
                try:
                    _, writer = await asyncio.open_connection(HOST, PORT)
                except OSError:
                    await asyncio.sleep(0.05)
                    continue
                writer.close()
                await writer.wait_closed()
                break
    except BaseException:
        await stop_capability()
        raise
    env.add_capability(Capability.mcp(name="tools", url=f"http://{HOST}:{PORT}/mcp"))


@env.shutdown
async def stop_capability() -> None:
    global _mcp_task
    task, _mcp_task = _mcp_task, None
    if task is not None:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task


@env.template(id="acknowledge-synthetic-probe")
async def acknowledge_synthetic_probe():
    global _active
    if _active is not None:
        raise RuntimeError("Run this smoke proof with one rollout per process.")
    probe = Probe(reference=secrets.token_hex(16))
    _active = probe
    try:
        yield f"Use acknowledge_probe with this synthetic probe reference: {probe.reference}"
        yield Grade(
            reward=float(probe.acknowledged),
            info={"proof": "synthetic_probe", "acknowledged": probe.acknowledged},
        )
    finally:
        _active = None

