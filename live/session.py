"""One voice session. Login, benchmark policy, and model tools are outside this socket."""
import asyncio
import math
from collections import deque
from contextlib import suppress
from struct import Struct
from time import perf_counter

FRAME_SAMPLES = 320
FRAME_BYTES = FRAME_SAMPLES * 2
PCM_FRAME = Struct("<320h")
TRAILING_FRAMES = 28
MAX_SPEECH_FRAMES = 900
SYSTEM = {
    "role": "system",
    "content": (
        "You are the voice assistant in Line Test. Answer in plain spoken English. "
        "Be brief and use one or two sentences. Pay attention to corrections from the "
        "caller and use the latest details they provided. Do not use Markdown."
    ),
}


class Call:
    def __init__(self, socket, engines, call_id, voice_threshold=280):
        self.socket = socket
        self.engines = engines
        self.id = call_id
        self.origin = perf_counter()
        self.voice_threshold = voice_threshold
        self.send_lock = asyncio.Lock()
        self.pre_roll = deque(maxlen=8)
        self.history = deque(maxlen=12)
        self.stream = None
        self.frame = 0
        self.streak = 0
        self.start_frame = 0
        self.last_voice = 0
        self.partial = ""
        self.turn = 0
        self.active = None
        self.response = None
        self.pending_answer = None
        self.played = False
        self.fault_armed = False

    def elapsed(self):
        return round((perf_counter() - self.origin) * 1000)

    async def event(self, name, **fields):
        async with self.send_lock:
            await self.socket.send_json({"event": name, "at_ms": self.elapsed(), **fields})

    async def audio(self, turn, data):
        # The metadata and its binary payload must stay adjacent on the socket.
        for start in range(0, len(data), 8192):
            async with self.send_lock:
                await self.socket.send_json({"event": "audio", "turn": turn})
                await self.socket.send_bytes(data[start:start + 8192])

    async def accept_frame(self, data):
        self.frame += 1
        samples = PCM_FRAME.unpack(data)
        loud = sum(sample * sample for sample in samples) >= self.voice_threshold ** 2 * FRAME_SAMPLES
        if self.stream is None:
            self.pre_roll.append(data)
            self.streak = self.streak + 1 if loud else 0
            if self.streak < 3:
                return
            await self.interrupt()
            self.stream = self.engines.new_stream()
            self.start_frame = self.frame - len(self.pre_roll) + 1
            self.last_voice = self.frame
            self.partial = ""
            await self.event("speech_started")
            for buffered in self.pre_roll:
                self.engines.recognize(self.stream, buffered)
            self.pre_roll.clear()
            return

        if loud:
            self.last_voice = self.frame
        result = self.engines.recognize(self.stream, data)
        if result and result != self.partial:
            self.partial = result
            await self.event("partial", text=result)

        if self.frame - self.last_voice < TRAILING_FRAMES and self.frame - self.start_frame < MAX_SPEECH_FRAMES:
            return
        endpoint = self.elapsed()
        # Supply right context for the recognizer before finalizing.
        self.engines.recognize(self.stream, bytes(FRAME_BYTES * 16))
        text = self.engines.finish_recognition(self.stream).strip()[:1000]
        self.stream = None
        self.streak = 0
        if not text:
            await self.event("speech_unrecognized")
            return

        self.turn += 1
        turn = self.turn
        self.active = turn
        self.played = False
        self.history.append({"role": "user", "content": text})
        await self.event(
            "user_turn", turn=turn, text=text, start_frame=self.start_frame,
            end_frame=self.last_voice, endpoint_ms=endpoint,
        )
        self.response = asyncio.create_task(self.reply(turn))

    async def interrupt(self):
        if self.active is None:
            return
        turn = self.active
        await self.cancel_response()
        self.active = None
        self.pending_answer = None
        await self.event("interrupted", turn=turn)

    async def cancel_response(self):
        if self.response:
            self.response.cancel()
            with suppress(asyncio.CancelledError):
                await self.response
            self.response = None

    async def control(self, message):
        kind = message.get("type")
        if kind == "fault":
            self.fault_armed = True
            await self.event("fault_armed")
        elif kind == "played" and message.get("turn") == self.active and self.active is not None and not self.played:
            value = message.get("first_audio_ms")
            if type(value) in (int, float) and math.isfinite(value) and 0 <= value <= 120_000:
                self.played = True
                await self.event("browser_playback", turn=self.active, first_audio_ms=round(value))
        elif kind == "finished" and self.active is not None and message.get("turn") == self.active and self.pending_answer and self.played:
            self.history.append({"role": "assistant", "content": self.pending_answer})
            await self.event("playback_finished", turn=self.active)
            self.pending_answer = None
            self.active = None

    async def reply(self, turn):
        provider, sent_audio, parts = "Piper", False, []
        fault = self.fault_armed
        self.fault_armed = False
        if fault:
            await self.event("fault_consumed", turn=turn)
        try:
            async with asyncio.timeout(32):
                started = self.elapsed()
                await self.event("model_started", turn=turn)
                async for phrase in self.engines.phrases([SYSTEM, *self.history]):
                    if not phrase:
                        continue
                    if not parts:
                        await self.event("model_first_phrase", turn=turn, duration_ms=self.elapsed() - started)
                    parts.append(phrase)
                    await self.event("assistant_text", turn=turn, text=" ".join(parts))
                    began = self.elapsed()
                    await self.event("synthesis_started", turn=turn, engine=provider)
                    if provider == "Piper":
                        try:
                            async with asyncio.timeout(2.5):
                                if fault and not sent_audio:
                                    # Delay the request beyond its real deadline, before any audio is emitted.
                                    await asyncio.sleep(3)
                                data = await self.engines.primary(phrase)
                                if not data:
                                    raise RuntimeError("Primary returned no audio")
                        except Exception as exc:
                            if sent_audio:
                                raise
                            await self.event(
                                "primary_failed", turn=turn, engine=provider, injected=fault,
                                reason="timeout" if isinstance(exc, TimeoutError) else "error",
                                duration_ms=self.elapsed() - began,
                            )
                            provider = "eSpeak NG"
                            began = self.elapsed()
                            await self.event("synthesis_started", turn=turn, engine=provider)
                            data = await asyncio.wait_for(self.engines.backup(phrase), timeout=4)
                    else:
                        data = await asyncio.wait_for(self.engines.backup(phrase), timeout=4)
                    if not data:
                        raise RuntimeError("Engine returned no audio")
                    await self.event(
                        "synthesis_ready", turn=turn, engine=provider, duration_ms=self.elapsed() - began,
                        first=not sent_audio,
                    )
                    await self.audio(turn, data)
                    sent_audio = True

                if not sent_audio:
                    raise RuntimeError("No reply")
                self.pending_answer = " ".join(parts)
                await self.event("response_done", turn=turn, engine=provider)
        except Exception:
            self.pending_answer = None
            self.active = None
            await self.event("response_failed", turn=turn)
