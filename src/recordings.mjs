import { readFileSync, statSync } from 'node:fs';
import { publicManifest, validateRun } from './artifacts.mjs';
import { DEV_SEEDS, TASKS, hash } from './tasks.mjs';

const directory = new URL('../results/catalog-evidence/', import.meta.url);
const maxExportBytes = 5 * 1024 * 1024;
const modes = new Set(['reference', 'negative_control']);

export function loadRecordings(source = directory) {
  const file = new URL('runs.jsonl', source);
  const recordings = new Map();
  try {
    const summary = JSON.parse(readFileSync(new URL('manifest.json', source), 'utf8'));
    if (summary.invalid !== 0 || statSync(file).size > maxExportBytes) return null;
    const contents = readFileSync(file, 'utf8');
    if (hash(contents) !== summary.sha256) return null;
    const lines = contents.trimEnd().split('\n');
    if (lines.length !== summary.exported) return null;
    const counts = { reference: { graded: 0, passes: 0 }, negative_control: { graded: 0, passes: 0 } };
    const cases = new Set(TASKS.map(({ id }) => id));
    const pairs = new Map();
    for (const line of lines) {
      const run = JSON.parse(line);
      if (run.split !== 'dev' || run.status !== 'COMPLETED' || !modes.has(run.mode) ||
          !cases.has(run.task_id) || !DEV_SEEDS.includes(run.seed)) continue;
      const raw = run.events.map((event) => JSON.stringify(event)).join('\n') + '\n';
      const events = validateRun(run, raw);
      if (!run.grade) continue;
      const count = counts[run.mode];
      count.graded++;
      count.passes += Number(run.strict_pass);
      if (run.seed === DEV_SEEDS[0]) {
        if (recordings.has(run.run_id)) return null;
        const cohort = [run.instance_sha256, run.environment_sha256, run.grader_sha256].join('/');
        const pair = pairs.get(run.task_id) ?? { cohort, seen: new Set() };
        if (pair.cohort !== cohort || pair.seen.has(run.mode)) return null;
        pair.seen.add(run.mode);
        pairs.set(run.task_id, pair);
        recordings.set(run.run_id, { manifest: publicManifest(run), events });
      }
    }
    return { recordings, counts, since: [...recordings.values()][0]?.manifest.start_at ?? null };
  } catch {
    return null;
  }
}
