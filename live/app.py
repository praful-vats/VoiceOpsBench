"""Private FastAPI worker. The Line Test server proxies its two public entry points."""
import asyncio
import json
import logging
import os
from collections import deque
from contextlib import asynccontextmanager
from time import monotonic
from uuid import uuid4

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse

from live.engines import Engines
from live.session import Call, FRAME_BYTES

log = logging.getLogger("line-test.live")
starts = deque()
active = False
DURATION = 180


@asynccontextmanager
async def lifespan(app):
    app.state.engines = None
    try:
        app.state.engines = Engines(
            os.environ.get("LINE_TEST_MODELS", "models"),
            os.environ.get("LINE_TEST_LLM_URL", "http://127.0.0.1:8090"),
        )
    except Exception as error:
        log.error("Local voice engines failed to initialize: %s", error)
    yield
    if app.state.engines:
        await app.state.engines.close()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/live/health")
async def health():
    engines = app.state.engines
    ready = bool(engines and await engines.ready())
    return JSONResponse({"ready": ready}, status_code=200 if ready else 503)


@app.websocket("/live/ws")
async def voice(socket: WebSocket):
    global active
    await socket.accept()
    now = monotonic()
    while starts and starts[0] < now - 60:
        starts.popleft()
    if active or len(starts) >= 12:
        await socket.close(1013, "Voice line is busy. Try again shortly.")
        return

    # Reserve the session before the readiness await can yield.
    active = True
    starts.append(now)
    call = None
    try:
        engines = app.state.engines
        if engines is None or not await engines.ready():
            await socket.close(1013, "Voice engines are starting or unavailable.")
            return
        call = Call(socket, engines, str(uuid4()), int(os.environ.get("LINE_TEST_VOICE_THRESHOLD", "280")))
        await call.event("ready", call_id=call.id, max_seconds=DURATION)
        async with asyncio.timeout(DURATION):
            credits, credited = 100, monotonic()
            while True:
                message = await socket.receive()
                if message["type"] == "websocket.disconnect":
                    break
                now = monotonic()
                credits = min(100, credits + (now - credited) * 65)
                credited = now
                if credits < 1:
                    await socket.close(1008, "Audio was sent too quickly.")
                    break
                credits -= 1
                data = message.get("bytes")
                if data is not None and len(data) == FRAME_BYTES:
                    await call.accept_frame(data)
                elif data is not None:
                    await socket.close(1003, "Expected 20 ms mono PCM audio frames.")
                    break
                else:
                    raw = message.get("text")
                    try:
                        control = json.loads(raw) if raw and len(raw) <= 512 else None
                    except ValueError:
                        control = None
                    if not isinstance(control, dict):
                        await socket.close(1003, "Invalid call event.")
                        break
                    await call.control(control)
    except TimeoutError:
        try:
            await socket.close(1000, "Call time limit reached.")
        except (RuntimeError, WebSocketDisconnect):
            pass
    except WebSocketDisconnect:
        pass
    finally:
        try:
            if call:
                await call.cancel_response()
        finally:
            active = False
