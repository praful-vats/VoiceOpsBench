"""Local model adapters. Browser audio on the wire is mono PCM16 at 16 kHz."""
import asyncio
import io
import json
import os
import re
import shutil
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx
import numpy as np

RATE = 16_000
MODEL = "line-test"
PHRASE = re.compile(r"[.!?](?=\s)")


def pcm16(samples, rate):
    if rate != RATE:
        indexes = np.arange(round(len(samples) * RATE / rate)) * rate / RATE
        samples = np.interp(indexes, np.arange(len(samples)), samples)
    return np.asarray(samples, dtype="<i2").tobytes()


class Engines:
    def __init__(self, directory, llm_url):
        import sherpa_onnx
        from piper import PiperVoice

        directory = Path(directory)
        asr = directory / "asr"
        self.recognizer = sherpa_onnx.OnlineRecognizer.from_transducer(
            tokens=str(asr / "tokens.txt"),
            encoder=str(asr / "encoder.onnx"),
            decoder=str(asr / "decoder.onnx"),
            joiner=str(asr / "joiner.onnx"),
            sample_rate=RATE,
            feature_dim=80,
            num_threads=2,
            enable_endpoint_detection=False,
        )
        self.voice = PiperVoice.load(str(directory / "tts" / "voice.onnx"))
        self.espeak = shutil.which(os.environ.get("LINE_TEST_ESPEAK", "espeak-ng"))
        if not self.espeak:
            raise RuntimeError("Install eSpeak NG and make its executable available.")
        self.cpu = ThreadPoolExecutor(max_workers=1, thread_name_prefix="piper")
        self.client = httpx.AsyncClient(base_url=llm_url, timeout=20)
        self.primary_busy = False

    async def ready(self):
        try:
            return (await self.client.get("/health", timeout=1)).is_success
        except httpx.HTTPError:
            return False

    async def close(self):
        await self.client.aclose()
        self.cpu.shutdown(wait=False, cancel_futures=True)

    def new_stream(self):
        return self.recognizer.create_stream()

    def recognize(self, stream, pcm):
        frames = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
        stream.accept_waveform(RATE, frames)
        while self.recognizer.is_ready(stream):
            self.recognizer.decode_stream(stream)
        return self.recognizer.get_result(stream).strip()

    def finish_recognition(self, stream):
        stream.input_finished()
        while self.recognizer.is_ready(stream):
            self.recognizer.decode_stream(stream)
        return self.recognizer.get_result(stream).strip()

    async def phrases(self, messages):
        pending = ""
        async with self.client.stream("POST", "/v1/chat/completions", json={
            "model": MODEL,
            "messages": messages,
            "stream": True,
            "max_tokens": 112,
            "temperature": 0,
        }) as response:
            response.raise_for_status()
            complete = False
            async for line in response.aiter_lines():
                if not line.startswith("data: "):
                    continue
                data = line[6:]
                if data == "[DONE]":
                    complete = True
                    break
                chunk = json.loads(data)
                if "error" in chunk:
                    raise RuntimeError("Model returned an error")
                choices = chunk.get("choices")
                if not choices:
                    continue
                delta = choices[0]["delta"]
                pending += delta.get("content") or ""
                match = PHRASE.search(pending, 15)
                if match or len(pending) >= 180:
                    end = match.end() if match else pending.rfind(" ", 0, 180)
                    end = end if end > 0 else 180
                    yield pending[:end].strip()
                    pending = pending[end:].lstrip()
        if not complete:
            raise RuntimeError("Model stream ended prematurely")
        if pending.strip():
            yield pending.strip()

    async def primary(self, phrase):
        if self.primary_busy:
            raise RuntimeError("Primary worker busy")
        self.primary_busy = True

        def synthesize():
            return b"".join(
                pcm16(np.frombuffer(chunk.audio_int16_bytes, dtype="<i2"), chunk.sample_rate)
                for chunk in self.voice.synthesize(phrase)
                if chunk.audio_int16_bytes
            )

        # The executor may still be running after a caller interrupts or times out.
        # Keep the admission slot until the actual work has stopped.
        loop = asyncio.get_running_loop()
        job = loop.run_in_executor(self.cpu, synthesize)
        def release(result):
            self.primary_busy = False
            if not result.cancelled():
                result.exception()
        job.add_done_callback(release)
        return await asyncio.shield(job)

    async def backup(self, phrase):
        proc = await asyncio.create_subprocess_exec(
            self.espeak, "--stdin", "--stdout", "-v", "en-us", "-s", "165",
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            data, _ = await proc.communicate(phrase.encode("utf-8"))
        finally:
            if proc.returncode is None:
                try:
                    proc.kill()
                except ProcessLookupError:
                    pass
                await proc.communicate()
        if proc.returncode:
            raise RuntimeError("Backup synthesis failed")
        with wave.open(io.BytesIO(data)) as audio:
            if audio.getsampwidth() != 2 or audio.getnchannels() != 1:
                raise RuntimeError("Unexpected backup audio format")
            return pcm16(np.frombuffer(audio.readframes(audio.getnframes()), dtype="<i2"), audio.getframerate())
