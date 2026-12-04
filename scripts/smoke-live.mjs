import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { readFileSync } from 'node:fs';

function wav(path) {
  const file = readFileSync(path);
  assert.ok(file.length <= 600_000, 'Each input must be under 18 seconds.');
  assert.equal(file.toString('ascii', 0, 4), 'RIFF');
  assert.equal(file.toString('ascii', 8, 12), 'WAVE');
  let pcm = null;
  let validFormat = false;
  for (let pos = 12; pos + 8 <= file.length;) {
    const type = file.toString('ascii', pos, pos + 4);
    const size = file.readUInt32LE(pos + 4);
    const start = pos + 8;
    assert.ok(start + size <= file.length, 'WAV data is truncated.');
    if (type === 'fmt ' && size >= 16) {
      validFormat = file.readUInt16LE(start) === 1 && file.readUInt16LE(start + 2) === 1 &&
        file.readUInt32LE(start + 4) === 16000 && file.readUInt16LE(start + 14) === 16;
    }
    if (type === 'data') pcm = file.subarray(start, start + size);
    pos = start + size + (size % 2);
  }
  assert.ok(validFormat && pcm?.length && pcm.length % 2 === 0, 'Expected 16 kHz mono PCM16 WAV.');
  return pcm;
}

const [origin, firstFile, secondFile] = process.argv.slice(2);
if (!origin || !firstFile || !secondFile) throw new Error('Usage: node scripts/smoke-live.mjs ORIGIN FIRST.wav SECOND.wav');
const firstInput = wav(firstFile);
const secondInput = wav(secondFile);
const endpoint = new URL('/live/ws', origin);
endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
const socket = new WebSocket(endpoint, { headers: { Origin: new URL(origin).origin } });
socket.binaryType = 'arraybuffer';

const trace = [];
const samplesByTurn = new Map();
let audioTurn = null;
socket.addEventListener('message', ({ data }) => {
  if (data instanceof ArrayBuffer) {
    const pcm = new Int16Array(data);
    const metrics = samplesByTurn.get(audioTurn) ?? { peak: 0, samples: 0 };
    for (const sample of pcm) metrics.peak = Math.max(metrics.peak, Math.abs(sample));
    metrics.samples += pcm.length;
    samplesByTurn.set(audioTurn, metrics);
  } else {
    const entry = JSON.parse(data);
    if (entry.event === 'audio') audioTurn = entry.turn;
    else if (entry.event !== 'partial') trace.push(entry);
  }
});

async function waitFor(predicate) {
  for (let i = 0; i < 800; i++) {
    const entry = trace.find(predicate);
    if (entry) return entry;
    if (socket.readyState === WebSocket.CLOSED) throw new Error('The voice socket closed.');
    await sleep(50);
  }
  throw new Error('Timed out waiting for the voice worker.');
}

async function speak(audio, turn, engine) {
  for (let start = 0; start < audio.length + 32_000; start += 640) {
    assert.equal(socket.readyState, WebSocket.OPEN);
    const frame = Buffer.alloc(640);
    audio.copy(frame, 0, Math.min(start, audio.length), Math.min(start + 640, audio.length));
    socket.send(frame);
    await sleep(20);
  }
  const user = await waitFor((e) => e.event === 'user_turn' && e.turn === turn);
  const reply = await waitFor((e) => ['response_done', 'response_failed'].includes(e.event) && e.turn === turn);
  assert.equal(reply.event, 'response_done');
  assert.equal(reply.engine, engine);
  const media = samplesByTurn.get(turn);
  assert.ok(media?.samples > 320 && media.peak > 100, 'Expected audible PCM output.');
  const measured = await waitFor((e) => e.event === 'synthesis_ready' && e.turn === turn);
  // The terminal smoke client has no audio graph. Its acknowledgment only exercises the socket protocol.
  socket.send(JSON.stringify({ type: 'played', turn, first_audio_ms: measured.at_ms - user.endpoint_ms }));
  socket.send(JSON.stringify({ type: 'finished', turn }));
  await waitFor((e) => e.event === 'playback_finished' && e.turn === turn);
  return { transcript: user.text, engine, pcm_samples: media.samples };
}

try {
  const { call_id } = await waitFor((e) => e.event === 'ready');
  const primary = await speak(firstInput, 1, 'Piper');
  socket.send(JSON.stringify({ type: 'fault' }));
  await waitFor((e) => e.event === 'fault_armed');
  const backup = await speak(secondInput, 2, 'eSpeak NG');
  assert.ok(trace.some((e) => e.event === 'primary_failed' && e.turn === 2 && e.injected && e.reason === 'timeout'));
  console.log(JSON.stringify({ call_id, primary, backup, browser_playback_latency_measured: false }, null, 2));
} finally {
  socket.close();
}
