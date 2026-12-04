import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { api } from '../src/api.mjs';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return '127.0.0.1:' + server.address().port;
}

test('live call transport accepts the HTTPS site and split frontend origins', { timeout: 12_000 }, async (context) => {
  const worker = createServer((req, res) => {
    assert.equal(req.url, '/live/health');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ready":true}');
  });
  let upgrades = 0;
  worker.on('upgrade', (req, socket) => {
    upgrades++;
    assert.equal(req.url, '/live/ws');
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] +
      '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
      'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    socket.write(Buffer.from([0x82, 4, 40, 1, 20, 2]));
    socket.on('data', () => socket.end(Buffer.from([0x88, 2, 3, 232])));
  });
  const target = await listen(worker);
  const application = api({
    root: mkdtempSync(join(tmpdir(), 'line-test-')),
    voiceUrl: 'http://' + target,
    siteOrigin: 'https://line-test.example',
    publicOrigin: 'https://pages.example',
  });
  const host = await listen(application.server);
  context.after(async () => {
    await application.drain();
    await Promise.all([application.server, worker].map((server) => new Promise((resolve) => server.close(resolve))));
  });
  const live = await fetch('http://' + host + '/live.html');
  assert.match(await live.text(), /Start call/);
  assert.match(live.headers.get('content-security-policy'), /wss:\/\/line-test\.example/);
  const benchmarks = await fetch('http://' + host + '/benchmarks.html');
  assert.match(await benchmarks.text(), /Voice pipeline tests/);
  const bad = new WebSocket('ws://' + host + '/live/ws', { headers: { Origin: 'https://other.example' } });
  await once(bad, 'error');
  assert.equal(upgrades, 0);
  for (const Origin of ['https://line-test.example', 'https://pages.example']) {
    const headers = { Origin };
    const health = await fetch('http://' + host + '/live/health', { headers });
    assert.deepEqual(await health.json(), { ready: true });
    const call = new WebSocket('ws://' + host + '/live/ws', { headers });
    call.binaryType = 'arraybuffer';
    const [event] = await once(call, 'message');
    assert.deepEqual([...new Uint8Array(event.data)], [40, 1, 20, 2]);
    call.send(new Uint8Array(640));
    await once(call, 'close');
  }
  assert.equal(upgrades, 2);
});

test('audio worklet drops interrupted samples and reports real render offsets', () => {
  let worklet;
  const events = [];
  const context = {
    sampleRate: 16000,
    currentFrame: 320,
    AudioWorkletProcessor: class {
      port = { postMessage: (message) => events.push(message) };
    },
    registerProcessor(name, constructor) { worklet = new constructor(); },
  };
  runInNewContext(readFileSync(new URL('../frontend/voice-worklet.js', import.meta.url), 'utf8'), context);
  const push = (data) => worklet.port.onmessage({ data });
  const render = (length) => {
    const output = new Float32Array(length);
    worklet.process([], [[output]]);
    return [...output];
  };
  push({ type: 'output', turn: 1, samples: new Int16Array([8192, 8192, 8192]) });
  assert.deepEqual(render(1), [0.25]);
  push({ type: 'reset' });
  context.currentFrame = 321;
  push({ type: 'output', turn: 2, samples: new Int16Array([-16384]) });
  push({ type: 'done', turn: 2 });
  assert.deepEqual(render(3), [-0.5, 0, 0]);
  assert.deepEqual(events.map(({ type, turn }) => [type, turn]), [['played', 1], ['played', 2], ['finished', 2]]);
  assert.equal(events[1].time, 321 / 16000);
});
