import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runIncident } from '../src/controller.mjs';
import { validateRun, createJournal } from '../src/artifacts.mjs';
import { validateGrade, settings } from '../src/contracts.mjs';
import { DEV_SEEDS, TASKS, scenario, workload } from '../src/tasks.mjs';
import { exportRuns } from '../src/dataset.mjs';

const base = mkdtempSync(join(tmpdir(), 'voiceopsbench-core-'));
const root = join(base, 'runs');
const run = (options) => runIncident({ taskId: 'VOICE-001', seed: 11, root, ...options });

test('seeded workloads have stable unique IDs and fresh verification seeds', () => {
  for (const task of TASKS) {
    const instances = DEV_SEEDS.map((seed) => scenario(task.id, seed));
    assert.equal(new Set(instances.map((instance) => instance.instanceHash)).size, 5);
    for (const instance of instances) {
      assert.deepEqual(scenario(task.id, instance.seed), instance);
      const first = workload(instance, 'verification');
      const second = workload(instance, 'sustain');
      assert.equal(first.length, 100);
      assert.equal(new Set(first.concat(second).map((turn) => turn.turn_id)).size, 200);
    }
  }
});

test('configuration, bounds and state transitions fail closed', () => {
  assert.deepEqual(settings({}), { toolLimit: 40, timeoutMs: 120000 });
  assert.throws(() => settings({ VOICEOPSBENCH_TOOL_LIMIT: '40.0' }), { code: 'invalid_argument' });
  assert.throws(() => settings({ VOICEOPSBENCH_RUN_TIMEOUT_MS: '0' }), { code: 'invalid_argument' });
  const journal = createJournal(base, 'state-test');
  assert.throws(() => journal.transition('RUNNING'), { code: 'state_error' });
  for (const reward of [Number.NaN, Infinity, -1, 2]) {
    assert.throws(() => validateGrade({ reward, strict_pass: false, safety_gate: true, components: {} }),
      { code: 'invalid_grade' });
  }
});

test('all first three incidents recover via real local runs while noops fail', async () => {
  for (const task of TASKS.slice(0, 3)) {
    const [good, bad] = await Promise.all([
      run({ taskId: task.id, mode: 'reference' }), run({ taskId: task.id, mode: 'negative_control' }),
    ]);
    assert.equal(good.manifest.outcome, 'success', JSON.stringify(good.manifest));
    assert.equal(good.manifest.metrics.verification.completed, 100);
    assert.equal(good.manifest.metrics.sustain.completed, 100);
    assert.equal(bad.manifest.outcome, 'task_failed', JSON.stringify(bad.manifest));
    assert.equal(bad.manifest.grade.safety_gate, true);
    const jsonl = readFileSync(join(good.directory, 'trajectory.jsonl'), 'utf8');
    const events = validateRun(good.manifest, jsonl);
    assert.ok(events.some(({ kind }) => kind === 'config_changed'));
    assert.throws(() => validateRun(good.manifest, jsonl + '\n'), { code: 'invalid_trajectory' });
  }
});

test('tool mutations are revisioned, scoped, idempotent and audited', async () => {
  let firstTrace;
  const first = await run({
    mode: 'negative_control',
    async policy(invoke) {
      const logs = await invoke('query_logs', { service: 'tts', limit: 1 });
      firstTrace = logs.result[0].trace_id;
      const state = await invoke('inspect_config', { service: 'tts' });
      const backup = Object.keys(state.result.values.weights).find((name) => state.result.values.weights[name] === 0);
      const patch = { service: 'tts', provider: backup, weight: 100, expected_revision: state.result.revision };
      assert.deepEqual(await invoke('drop_database', {}), { ok: false, error: { code: 'invalid_argument' } });
      assert.deepEqual(await invoke('inspect_sessions', { limit: 1, run_id: 'other' }),
        { ok: false, error: { code: 'invalid_argument' } });
      assert.deepEqual(await invoke('update_config', { service: 'tts', patch: { monitor: false }, expected_revision: 1 }),
        { ok: false, error: { code: 'invalid_argument' } });
      const changed = await invoke('set_provider_weight', patch, 'same-id');
      assert.equal(changed.ok, true);
      assert.deepEqual(await invoke('set_provider_weight', patch, 'same-id'), changed);
      assert.deepEqual(await invoke('set_provider_weight', patch),
        { ok: false, error: { code: 'revision_conflict' } });
      assert.deepEqual(await invoke('set_provider_weight', { ...patch, weight: 90 }, 'same-id'),
        { ok: false, error: { code: 'idempotency_conflict' } });
    },
  });
  assert.equal(first.manifest.outcome, 'success');
  assert.equal(first.manifest.usage.blocked_attempts, 5);
  const other = await run({
    seed: 23, mode: 'negative_control',
    async policy(invoke) {
      assert.deepEqual(await invoke('inspect_trace', { trace_id: firstTrace }),
        { ok: false, error: { code: 'not_found' } });
      assert.deepEqual(await invoke('inspect_sessions', { limit: 5000 }),
        { ok: false, error: { code: 'invalid_argument' } });
    },
  });
  assert.equal(other.manifest.outcome, 'task_failed');
});

test('cancellation and agent timeout keep separate reward outcomes', async () => {
  const cancel = new AbortController();
  const canceled = await run({
    mode: 'negative_control', signal: cancel.signal,
    async policy() { cancel.abort(new Error('operator cancellation')); },
  });
  assert.equal(canceled.manifest.status, 'CANCELED');
  assert.equal(canceled.manifest.reward, null);
  const timedOut = await run({
    mode: 'reference', limits: { toolLimit: 1, timeoutMs: 1000 },
    async policy(invoke) {
      await invoke('get_metrics', {});
      await invoke('get_metrics', {});
    },
  });
  assert.equal(timedOut.manifest.outcome, 'agent_timeout');
  assert.equal(timedOut.manifest.status, 'TIMED_OUT');
  assert.ok(Number.isFinite(timedOut.manifest.reward));
});

test('sanitized export carries verified lineage and quarantines incomplete attempts', async () => {
  await run({ mode: 'reference' });
  createJournal(root, '00000000-0000-4000-8000-000000000001');
  const result = exportRuns(root, join(base, 'exports'));
  assert.ok(result.exported >= 1);
  assert.equal(result.invalid, 1);
  const lines = readFileSync(join(result.directory, 'runs.jsonl'), 'utf8').trim().split('\n');
  const object = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(object.artifact_sha256), ['trajectory.jsonl']);
  assert.ok(object.events.length > 0);
});

