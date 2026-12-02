import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check, integer, MAX_SEED } from './contracts.mjs';
import { runIncident, health } from './controller.mjs';
import { DEV_SEEDS, TASKS } from './tasks.mjs';
import { exportRuns, report } from './dataset.mjs';
import { serve } from './api.mjs';

const artifactRoot = resolve(process.env.VOICEOPSBENCH_ARTIFACT_ROOT ?? 'results/local');
const root = resolve(artifactRoot, 'runs');
const [action, taskId, rawSeed, mode, ...extra] = process.argv.slice(2);
const cancellation = new AbortController();
for (const name of ['SIGINT', 'SIGTERM']) process.once(name, () => cancellation.abort(new Error('Canceled.')));

async function main() {
  if (action === 'health') return await health(root);
  if (action === 'serve') return await serve(root);
  if (action === 'run') {
    check(/^\d+$/.test(rawSeed ?? '') && !extra.length, 'invalid_argument', 'Expected a task, decimal seed and mode.');
    const seed = integer(Number(rawSeed), 0, MAX_SEED, 'seed');
    const data = await runIncident({ taskId, seed, mode, root, signal: cancellation.signal });
    if (['INFRA_ERROR', 'CANCELED'].includes(data.manifest.status)) process.exitCode = 1;
    return data;
  }
  if (['benchmark', 'benchmark-all'].includes(action)) {
    const modes = ['healthy_control', 'negative_control', 'reference', 'oracle'];
    const runs = [];
    const expectations = { healthy_control: true, negative_control: false, reference: true, oracle: true };
    const selection = action === 'benchmark' ? TASKS.slice(0, 3) : TASKS;
    for (const task of selection) {
      for (const seed of DEV_SEEDS) {
        for (const mode of modes) {
          cancellation.signal.throwIfAborted();
          const { manifest } = await runIncident({ taskId: task.id, seed, mode, root, signal: cancellation.signal });
          runs.push({ id: manifest.run_id, task: task.id, seed, mode, outcome: manifest.outcome,
            strict_pass: manifest.strict_pass, reward: manifest.reward, duration_ms: manifest.duration_ms });
          const valid = manifest.strict_pass === expectations[mode];
          if (!valid) process.exitCode = 1;
        }
      }
    }
    const batch = { schema_version: '1.0.0', experiment: 'development-catalog-controls-v2', runs };
    const directory = resolve(artifactRoot, 'batches');
    mkdirSync(directory, { recursive: true });
    const path = resolve(directory, `controls-${runs[0].id}.json`);
    writeFileSync(path, JSON.stringify(batch, null, 2) + '\n', { flag: 'wx' });
    return { path, attempts: runs.length, calibrated: process.exitCode !== 1 };
  }
  if (action === 'export') {
    const result = exportRuns(root, resolve(artifactRoot, 'exports'));
    if (result.invalid > 0) process.exitCode = 1;
    return result;
  }
  if (action === 'report') return report(resolve(artifactRoot, 'batches'));
  throw new Error('Usage: node src/cli.mjs health | serve | run TASK SEED MODE | benchmark | benchmark-all | export | report');
}

try {
  const output = await main();
  if (output !== undefined) console.log(JSON.stringify(output, null, 2));
}
catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

