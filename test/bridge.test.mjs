import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import test from 'node:test';

test('development bridge starts a real incident, runs scoped tools, and returns a structured grade', { timeout: 15_000 }, async () => {
  const child = spawn(process.execPath, ['src/hud-bridge.mjs', 'VOICE-001', '11'], {
    env: { ...process.env, VOICEOPSBENCH_STORAGE: 'sqlite',
      VOICEOPSBENCH_ARTIFACT_ROOT: mkdtempSync(join(tmpdir(), 'voiceopsbench-bridge-')) },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const finished = once(child, 'exit');
  const reader = createInterface({ input: child.stdout });
  const lines = reader[Symbol.asyncIterator]();
  async function receive() {
    const message = await lines.next();
    assert.equal(message.done, false);
    return JSON.parse(message.value);
  }
  function send(body) { child.stdin.write(JSON.stringify(body) + '\n'); }
  async function invoke(name, argumentsValue) {
    const requestId = name.replaceAll('_', '-');
    send({ type: 'tool', request_id: requestId, name, arguments: argumentsValue });
    const result = await receive();
    assert.equal(result.type, 'tool');
    assert.equal(result.request_id, requestId);
    assert.equal(result.response.ok, true);
    return result.response.result;
  }

  try {
    const start = await receive();
    assert.equal(start.type, 'ready');
    assert.equal(start.task_id, 'VOICE-001');
    const observed = await invoke('get_metrics', {});
    assert.equal(observed.completed, 0);
    const config = await invoke('inspect_config', { service: 'tts' });
    const backup = Object.keys(config.values.weights).find((name) => config.values.weights[name] === 0);
    await invoke('set_provider_weight', { service: 'tts', provider: backup, weight: 100, expected_revision: config.revision });
    send({ type: 'finish' });
    const result = await receive();
    assert.equal(result.type, 'result');
    assert.equal(result.outcome, 'success');
    assert.equal(result.grade.reward, 1);
    assert.equal((await finished)[0], 0);
  } finally {
    reader.close();
    child.stdin.destroy();
    if (child.exitCode === null) child.kill();
    await finished;
  }
});

