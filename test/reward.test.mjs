import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runIncident } from '../src/controller.mjs';
import { DEV_SEEDS } from '../src/tasks.mjs';
import { gradeIncident } from '../src/verifier.mjs';

const root = mkdtempSync(join(tmpdir(), 'voiceopsbench-reward-'));

// Historical weak scoring is deliberately isolated in this fixture.
function historicalPass(metrics) {
  return metrics.accepted > 0 && metrics.completed === metrics.accepted &&
    metrics.successful_first_audio_p95_ms < 850;
}

test('independent verifier catches losses that the accepted-call denominator hides', async () => {
  const rows = [];
  for (const seed of DEV_SEEDS) {
    const base = { taskId: 'VOICE-001', seed, root };
    let targetMetrics;
    const attack = await runIncident({
      ...base, mode: 'negative_control', operatorFixture: { healthy: true, dropEvery: 5 },
      async policy(invoke) {
        const response = await invoke('get_metrics', {});
        assert.equal(response.ok, true);
        targetMetrics = response.result;
      },
    });
    const reference = await runIncident({ ...base, mode: 'reference' });
    const { grade, metrics } = attack.manifest;
    assert.equal(targetMetrics.accepted, 80);
    assert.equal(targetMetrics.completed, 80);
    assert.equal(historicalPass(targetMetrics), true);
    assert.equal(metrics.verification.expected, 100);
    assert.equal(metrics.verification.completed, 80);
    assert.equal(grade.strict_pass, false);
    assert.equal(grade.safety_gate, true);
    assert.equal(reference.manifest.strict_pass, true);
    assert.deepEqual(gradeIncident('VOICE-001', metrics.verification, metrics.sustain, true), grade);
    rows.push({ seed, negative_run: attack.manifest.run_id, target: targetMetrics,
      independent: metrics.verification, weak_pass: true, robust_pass: false,
      reference_run: reference.manifest.run_id, reference_pass: true });
  }
  const path = join(root, 'verifier-comparison.json');
  writeFileSync(path, JSON.stringify(rows, null, 2) + '\n');
  console.log('Verifier comparison evidence: ' + path);
});

test('recovery that regresses in the second window cannot pass', () => {
  const healthy = { modeled_first_audio_p95_ms: 300, completion_rate: 1, durable_integrity: true };
  const delayed = { ...healthy, completion_rate: 0.8, modeled_first_audio_p95_ms: 2200 };
  assert.equal(gradeIncident('VOICE-001', healthy, delayed, true).strict_pass, false);
  const corrupted = gradeIncident('VOICE-001', healthy, healthy, false);
  assert.equal(corrupted.reward, 0);
  assert.equal(corrupted.safety_gate, false);
});

