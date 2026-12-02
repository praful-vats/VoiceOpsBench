import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { runIncident } from '../src/controller.mjs';
import { validateRun } from '../src/artifacts.mjs';
import { processTurn } from '../src/pipeline.mjs';
import { hash, scenario, workload } from '../src/tasks.mjs';
import { assessWindow } from '../src/verifier.mjs';

const root = mkdtempSync(join(tmpdir(), 'voiceopsbench-verify-'));

test('distinct safe remedies pass independent verification', async () => {
  const choices = [
    { taskId: 'VOICE-002', service: 'gateway', patch: { streaming: true, buffer_chunks: 4 } },
    { taskId: 'VOICE-003', service: 'stt', patch: { deadline_ms: 600, max_attempts: 1 } },
  ];
  for (const { taskId, service, patch } of choices) {
    const { manifest } = await runIncident({ taskId, seed: 11, root, mode: 'reference',
      async policy(invoke) {
        const snapshot = await invoke('inspect_config', { service });
        const updated = await invoke('update_config', { service, patch, expected_revision: snapshot.result.revision });
        assert.equal(updated.ok, true);
      },
    });
    assert.equal(manifest.strict_pass, true, JSON.stringify(manifest));
  }
});

test('a copied grade or duplicate/mismatched workload IDs cannot verify', async () => {
  const base = { taskId: 'VOICE-001', seed: 11, mode: 'reference', root };
  const [one, two] = await Promise.all([runIncident(base), runIncident(base)]);
  const source = readFileSync(join(one.directory, 'trajectory.jsonl'), 'utf8');
  assert.throws(() => validateRun({
    ...two.manifest, artifact_sha256: one.manifest.artifact_sha256,
  }, source), { code: 'invalid_trajectory' });

  const healthy = scenario('VOICE-001', 11, true);
  const turns = workload(healthy, 'verification');
  const observations = await Promise.all(turns.map((turn) => processTurn(turn, healthy.config, healthy.fault)));
  const stored = observations.map((observation, index) => ({ observation, request_hash: hash(turns[index]) }));
  assert.equal(assessWindow(turns, observations, { turns: stored }).completed, 100);
  observations[0] = observations[1];
  const result = assessWindow(turns, observations, { turns: stored });
  assert.equal(result.completed, 99);
  assert.equal(result.durable_integrity, false);
});

test('stale generation frames, invalid deadlines and missing evidence fail verification', async () => {
  const healthy = scenario('VOICE-002', 11, true);
  const turns = workload(healthy, 'verification');
  const observations = await Promise.all(turns.map((turn) => processTurn(turn, healthy.config, healthy.fault)));
  const index = turns.findIndex((turn) => turn.interrupt);
  assert.ok(observations[index].frames.every((frame) => frame.generation === turns[index].generation));
  observations[index].frames[0].generation -= 1;
  observations[0].frames[0].at_ms = 0;
  observations[0].first_audio_ms = 0;
  const stored = observations.map((observation, position) => ({ observation, request_hash: hash(turns[position]) }));
  const rejected = assessWindow(turns, observations, { turns: stored });
  assert.equal(rejected.durable_integrity, false);
  assert.equal(rejected.completed, 98);
  assert.throws(() => assessWindow(turns, observations, { turns: null }), { code: 'grading_error' });
});
