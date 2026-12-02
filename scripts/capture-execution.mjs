import { copyFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runIncident } from '../src/controller.mjs';
import { exportRuns } from '../src/dataset.mjs';

const destination = resolve(process.argv[2] ?? 'results/execution-controls');
const root = mkdtempSync(join(tmpdir(), 'voiceops-execution-'));
for (const taskId of ['VOICE-001', 'VOICE-004', 'VOICE-012']) {
  for (const mode of ['reference', 'negative_control']) {
    const { manifest } = await runIncident({ taskId, seed: 11, mode, root: join(root, 'runs'), storage: null });
    if (manifest.strict_pass !== (mode === 'reference')) throw new Error('Unexpected control result: ' + manifest.run_id);
    console.log(taskId, mode, manifest.run_id, 'reward', manifest.reward);
  }
}
const { directory, exported, invalid } = exportRuns(join(root, 'runs'), join(root, 'exports'));
if (exported !== 6 || invalid !== 0) throw new Error('Could not export all six controls.');
mkdirSync(destination, { recursive: true });
for (const file of ['manifest.json', 'runs.jsonl', 'lineage.json']) {
  copyFileSync(join(directory, file), join(destination, file));
}

