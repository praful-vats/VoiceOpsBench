"""Exercise actual call control with bounded in-process engine test doubles."""
import asyncio
import unittest

from live.session import Call, FRAME_BYTES, PCM_FRAME, TRAILING_FRAMES

LOUD = PCM_FRAME.pack(*([1000] * 320))
QUIET = bytes(FRAME_BYTES)


class Socket:
    def __init__(self):
        self.events = []
        self.audio = []

    async def send_json(self, payload):
        self.events.append(payload)

    async def send_bytes(self, data):
        self.audio.append(data)


class Engines:
    def __init__(self):
        self.transcript = "The order is 4827"
        self.requests = []
        self.fail = False
        self.block = False
        self.started = asyncio.Event()

    def new_stream(self):
        return object()

    def recognize(self, stream, samples):
        return self.transcript

    def finish_recognition(self, stream):
        return self.transcript

    async def phrases(self, messages):
        self.requests.append(messages)
        yield "I have that."

    async def primary(self, phrase):
        self.started.set()
        if self.block:
            await asyncio.Future()
        if self.fail:
            raise RuntimeError("test provider failure")
        return b"\x11\x22"

    async def backup(self, phrase):
        return b"\x44\x55"


class LiveCallTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.socket = Socket()
        self.engines = Engines()
        self.call = Call(self.socket, self.engines, "same-call")
        self.addAsyncCleanup(self.call.cancel_response)

    async def speak(self):
        for frame in [LOUD] * 10 + [QUIET] * TRAILING_FRAMES:
            await self.call.accept_frame(frame)

    async def acknowledge(self, turn):
        await self.call.control({"type": "played", "turn": turn, "first_audio_ms": 600})
        await self.call.control({"type": "finished", "turn": turn})

    async def test_same_session_recovers_through_backup_and_confirms_playback(self):
        await self.speak()
        await self.call.response
        await self.acknowledge(1)
        self.engines.fail = True
        self.engines.transcript = "What was my order number?"
        await self.speak()
        await self.call.response
        await self.call.control({"type": "finished", "turn": 2})
        self.assertEqual(self.call.active, 2)
        await self.acknowledge(2)
        self.assertEqual(self.call.id, "same-call")
        self.assertEqual([m["content"] for m in self.engines.requests[-1][1:]], [
            "The order is 4827", "I have that.", "What was my order number?",
        ])
        self.assertEqual(self.socket.audio, [b"\x11\x22", b"\x44\x55"])
        events = [(e["event"], e.get("engine")) for e in self.socket.events if e.get("turn") == 2]
        self.assertIn(("primary_failed", "Piper"), events)
        self.assertIn(("response_done", "eSpeak NG"), events)
        self.assertIn(("playback_finished", None), events)

    async def test_interrupt_cancels_work_and_ignores_old_playback(self):
        self.engines.block = True
        await self.speak()
        await self.engines.started.wait()
        first = self.call.response
        self.engines.transcript = "Correction, 4828"
        self.engines.block = False
        await self.speak()
        await self.call.response
        await self.acknowledge(1)
        self.assertTrue(first.cancelled())
        self.assertEqual(self.socket.audio, [b"\x11\x22"])
        self.assertEqual(self.call.active, 2)
        self.assertEqual(self.engines.requests[-1][-1]["content"], "Correction, 4828")
        self.assertFalse(any(e["event"] == "playback_finished" for e in self.socket.events))

    async def test_one_shot_timeout_actually_waits_for_deadline(self):
        await self.call.control({"type": "fault"})
        await self.speak()
        await self.call.response
        failure = next(e for e in self.socket.events if e["event"] == "primary_failed")
        self.assertTrue(failure["injected"])
        self.assertEqual(failure["reason"], "timeout")
        self.assertGreaterEqual(failure["duration_ms"], 2450)
        self.assertFalse(self.call.fault_armed)
        self.assertEqual(self.socket.audio, [b"\x44\x55"])


if __name__ == "__main__":
    unittest.main()
