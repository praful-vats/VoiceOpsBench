import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check } from './contracts.mjs';
import { publicManifest, REDACTION_VERSION, validateRun } from './artifacts.mjs';
import { hash } from './tasks.mjs';

function readJSON(path) { return JSON.parse(readFileSync(path, 'utf8')); }
function writeJSON(path, value) {
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}

function fingerprint(manifest, events) {
  // Ignore run IDs, wall times, trace IDs and call IDs. Retain task, mode, actions and outcome.
  const actions = events.filter((event) => event.kind === 'tool_requested')
    .map(({ payload }) => payload.name);
  return hash([manifest.task_id, manifest.task_version, manifest.mode, actions, manifest.outcome, manifest.reward]);
}

export function exportRuns(root, outputRoot) {
  const directory = join(outputRoot, randomUUID());
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const quarantine = [];
  const lineage = [];
  const records = [];
  const exact = new Map();
  const near = new Map();
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[0-9a-f-]{36}$/.test(entry.name)) continue;
    const name = entry.name;
    const source = join(root, name);
    const manifestPath = join(source, 'manifest.json');
    if (!existsSync(manifestPath)) {
      quarantine.push({ run_id: name, reason: 'No terminal manifest. Preserve raw evidence for inspection.' });
      continue;
    }
    try {
      const manifest = readJSON(manifestPath);
      check(manifest.run_id === name, 'invalid_trajectory', 'Manifest does not belong to this run.');
      const raw = readFileSync(join(source, 'trajectory.jsonl'), 'utf8');
      const privateEvidence = readFileSync(join(source, 'operator', 'probes.json'), 'utf8');
      check(hash(privateEvidence) === manifest.artifact_sha256['operator/probes.json'] &&
        JSON.parse(privateEvidence).run_id === name, 'invalid_trajectory', 'Operator evidence integrity mismatch.');
      const events = validateRun(manifest, raw);
      const validated = { ...publicManifest(manifest), events };
      const content = hash(events.map(({ kind, payload }) => {
        const { call_id, latency_ms, wall_clock_ms, ...stable } = payload;
        return [kind, stable];
      }));
      const family = fingerprint(manifest, events);
      lineage.push({
        run_id: name, source_sha256: hash(raw), exported_sha256: hash(validated),
        exact_duplicate_of: exact.get(content) ?? null, near_duplicate_of: near.get(family) ?? null,
      });
      if (!exact.has(content)) exact.set(content, name);
      if (!near.has(family)) near.set(family, name);
      records.push(JSON.stringify(validated));
    } catch (error) {
      quarantine.push({ run_id: name, reason: error.code === 'invalid_trajectory' ? error.message : 'Invalid artifact encoding or structure.' });
    }
  }
  const dataset = records.length ? records.join('\n') + '\n' : '';
  writeFileSync(join(directory, 'runs.jsonl'), dataset, { flag: 'wx', mode: 0o600 });
  writeJSON(join(directory, 'lineage.json'), lineage);
  writeJSON(join(directory, 'quarantine.json'), quarantine);
  writeJSON(join(directory, 'splits.json'), { dev: lineage.map((item) => item.run_id), train: [], test: [] });
  const summary = { dataset_version: 'dev-trajectories/1.0.0', redaction_policy_version: REDACTION_VERSION,
    exported: records.length, invalid: quarantine.length, sha256: hash(dataset) };
  writeJSON(join(directory, 'manifest.json'), summary);
  return { ...summary, directory };
}

export function report(batchDirectory) {
  const entries = readdirSync(batchDirectory).filter((name) => /^controls-[0-9a-f-]{36}\.json$/.test(name));
  check(entries.length > 0, 'missing_experiment', 'Run development controls before generating a report.');
  const batches = entries.map((name) => readJSON(join(batchDirectory, name)));
  const summaries = batches.map((batch) => {
    const controls = {};
    for (const run of batch.runs) {
      const key = run.task + '/' + run.mode;
      const group = controls[key] ??= { initiated: 0, valid: 0, strict_pass: 0, reward_sum: 0 };
      group.initiated++;
      if (run.reward !== null) {
        group.valid++;
        group.strict_pass += Number(run.strict_pass);
        group.reward_sum += run.reward;
      }
    }
    return { experiment: batch.experiment, first_run_id: batch.runs[0]?.id ?? null, controls };
  });
  return { model_evaluation: 'not_run', model_rows: [], batches: summaries };
}

