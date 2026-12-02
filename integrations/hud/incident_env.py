"""Development adapter from native HUD lifecycle to the independent incident controller."""

import asyncio
import json
import os
import secrets
from dataclasses import dataclass, field
from hmac import compare_digest
from pathlib import Path
from typing import Literal

from fastmcp import FastMCP
from hud import Environment, Grade
from hud.capabilities import Capability

ROOT = Path(__file__).resolve().parents[2]
HOST = "127.0.0.1"
PORT = int(os.environ.get("VOICEOPSBENCH_INCIDENT_MCP_PORT", "18041"))
if not 1024 <= PORT <= 65535:
    raise ValueError("VOICEOPSBENCH_INCIDENT_MCP_PORT must be between 1024 and 65535")

env = Environment(name="voiceopsbench-development", version="0.2.0-dev.0")
mcp = FastMCP(name="VoiceOpsBench local operations")
ToolName = Literal[
    "list_services", "get_metrics", "query_logs", "inspect_trace",
    "inspect_config", "inspect_sessions", "set_provider_weight", "update_config",
]
TaskId = Literal["VOICE-001", "VOICE-002", "VOICE-003", "VOICE-004", "VOICE-005", "VOICE-006", "VOICE-007", "VOICE-008", "VOICE-009", "VOICE-010", "VOICE-011", "VOICE-012", "VOICE-013", "VOICE-014", "VOICE-015", "VOICE-016", "VOICE-017", "VOICE-018", "VOICE-019", "VOICE-020"]
_server: asyncio.Task | None = None


@dataclass
class Session:
    process: asyncio.subprocess.Process
    reference: str
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    async def receive(self, expected_type: str) -> dict:
        async with asyncio.timeout(25):
            line = await self.process.stdout.readline()
        if not line:
            raise RuntimeError("The incident controller process ended prematurely.")
        body = json.loads(line)
        if not isinstance(body, dict) or body.get("type") != expected_type:
            raise RuntimeError("The incident controller did not return the expected event.")
        return body

    async def request(self, data: dict, response_type: str) -> dict:
        async with self.lock:
            self.process.stdin.write(json.dumps(data).encode() + b"\n")
            await self.process.stdin.drain()
            return await self.receive(response_type)

    async def close(self) -> None:
        self.process.stdin.close()
        try:
            async with asyncio.timeout(12):
                await self.process.wait()
        except TimeoutError:
            self.process.kill()
            await self.process.wait()


_active: Session | None = None
_launching = False


@mcp.tool
async def voiceops_tool(reference: str, name: ToolName, arguments: dict) -> dict:
    """Call a bounded operation for this incident.

    Start with list_services or get_metrics (arguments {}). query_logs takes service and limit.
    inspect_trace takes trace_id. inspect_sessions takes limit. inspect_config takes service.
    set_provider_weight takes service, provider, weight and expected_revision.
    update_config takes service, patch and expected_revision.
    """
    session = _active
    if session is None or len(reference) != 32 or not reference.isascii() or not compare_digest(reference, session.reference):
        return {"ok": False, "error": {"code": "scope_denied"}}
    request_id = secrets.token_hex(12)
    data = {"type": "tool", "request_id": request_id, "name": name, "arguments": arguments}
    if len(json.dumps(data).encode()) > 4096:
        return {"ok": False, "error": {"code": "invalid_argument"}}
    result = await session.request(data, "tool")
    if result.get("request_id") != request_id:
        raise RuntimeError("Tool response did not match the request.")
    return result["response"]


@env.initialize
async def start_capability() -> None:
    global _server
    _server = asyncio.create_task(mcp.run_async(transport="http", host=HOST, port=PORT))
    try:
        async with asyncio.timeout(10):
            while True:
                if _server.done():
                    await _server
                    raise RuntimeError("The MCP server exited before readiness.")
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
    global _server
    task, _server = _server, None
    if task is not None:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass


@env.template(id="voice-incident")
async def voice_incident(task_id: TaskId, seed: int):
    global _active, _launching
    if _active is not None or _launching:
        raise RuntimeError("Use one incident per development environment process.")
    if not 0 <= seed <= 0xFFFFFFFF:
        raise ValueError("Seed is outside the development range.")
    _launching = True
    session = None
    try:
        child_env = {
            key: value for key, value in os.environ.items()
            if key.upper() in {"PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP"}
            or key.startswith("VOICEOPSBENCH_")
        }
        subprocess = await asyncio.create_subprocess_exec(
            "node", str(ROOT / "src" / "hud-bridge.mjs"), task_id, str(seed),
            cwd=ROOT, env=child_env, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        session = Session(subprocess, secrets.token_hex(16))
        ready = await session.receive("ready")
        _active = session
        yield f"{ready['prompt']} Call voiceops_tool using run reference {session.reference}."
        result = await session.request({"type": "finish"}, "result")
        grade = result.get("grade")
        if grade is None:
            raise RuntimeError(f"Independent incident grade unavailable for {result['run_id']}.")
        yield Grade(
            reward=grade["reward"],
            info={"run_id": result["run_id"], "outcome": result["outcome"],
                  "strict_pass": grade["strict_pass"], "components": grade["components"]},
        )
    finally:
        _active = None
        _launching = False
        if session is not None:
            await session.close()

