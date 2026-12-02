import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, GRADED_OUTCOMES, SCHEMA_VERSION, validateGrade } from './contracts.mjs';
import { hash } from './tasks.mjs';

export const REDACTION_VERSION = 'public-events/1.0.0';
export const KINDS = Object.freeze([
  'state_changed', 'task_started', 'metric_sample', 'tool_requested', 'tool_result',
  'config_changed', 'verification_started', 'verification_finished', 'run_error', 'run_completed', 'execution',
]);
const AWAITING = new Set(['canceled', 'infra_setup_error', 'infra_tool_unavailable', 'infra_grading_error']);
const PUBLIC_FIELDS = Object.freeze([
  'schema_version', 'run_id', 'start_at', 'end_at', 'duration_ms', 'status', 'task_id', 'task_version',
  'split', 'seed', 'instance_sha256', 'fixture_sha256', 'environment_version', 'environment_sha256',
  'storage_profile', 'grader_sha256', 'node_version', 'tools_version', 'mode', 'outcome', 'grade',
  'failure_reason', 'metrics', 'usage', 'budget', 'reward', 'strict_pass', 'redaction_policy_version',
]);

export function publicManifest(manifest) {
  const safe = Object.fromEntries(PUBLIC_FIELDS.filter((key) => Object.hasOwn(manifest, key))
    .map((key) => [key, manifest[key]]));
  return redact({ ...safe, artifact_sha256: { 'trajectory.jsonl': manifest.artifact_sha256['trajectory.jsonl'] } });
}

const TRANSITIONS = Object.freeze({
  QUEUED: ['STARTING', 'CANCELED', 'INFRA_ERROR'],
  STARTING: ['READY', 'CANCELED', 'INFRA_ERROR'],
  READY: ['RUNNING', 'VERIFYING', 'CANCELED', 'INFRA_ERROR'],
  RUNNING: ['VERIFYING', 'CANCELED', 'INFRA_ERROR'],
  VERIFYING: ['COMPLETED', 'TIMED_OUT', 'CANCELED', 'INFRA_ERROR'],
  COMPLETED: [], TIMED_OUT: [], CANCELED: [], INFRA_ERROR: [],
});

function redact(value) {
  if (typeof value === 'string') {
    return value.replace(/(?:Bearer\s+[^\s,]+|SYNTHETIC_SECRET_[A-Za-z0-9_-]+|(?:[A-Za-z]:[\\/]|\/(?:home|tmp|var)\/)[^\s"']+)/gi,
      '[REDACTED]');
  }
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, val]) =>
      [key, /^(?:authorization|password|secret|token|api[_-]?key)$/i.test(key) ? '[REDACTED]' : redact(val)]));
  }
  return value;
}

export function createJournal(root, runId) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const directory = join(root, runId);
  mkdirSync(directory, { mode: 0o700 });
  const evidenceDir = join(directory, 'operator');
  mkdirSync(evidenceDir, { mode: 0o700 });
  const eventsPath = join(directory, 'trajectory.jsonl');
  writeFileSync(eventsPath, '', { flag: 'wx', mode: 0o600 });
  const started = new Date().toISOString();
  const startClock = performance.now();
  let seq = 0;
  let state = 'QUEUED';
  let finalized;
  let terminalRecorded = false;

  function event(kind, payload) {
    check(KINDS.includes(kind) && !terminalRecorded, 'event_error', 'Unexpected event.');
    const envelope = {
      schema_version: SCHEMA_VERSION, run_id: runId, seq: ++seq, event_id: randomUUID(),
      timestamp: new Date().toISOString(), monotonic_offset_ms: Math.floor(performance.now() - startClock),
      kind, producer: 'controller', payload: redact(payload),
    };
    appendFileSync(eventsPath, JSON.stringify(envelope) + '\n', { mode: 0o600 });
    terminalRecorded = kind === 'run_completed';
    return envelope;
  }

  function transition(next) {
    check(TRANSITIONS[state]?.includes(next), 'state_error', `Invalid transition from ${state} to ${next}.`);
    event('state_changed', { from: state, to: next });
    state = next;
  }

  function finalize(result, evidence) {
    if (finalized) return finalized;
    const evidenceText = JSON.stringify(evidence, null, 2) + '\n';
    writeFileSync(join(evidenceDir, 'probes.json'), evidenceText, { flag: 'wx', mode: 0o600 });
    event('run_completed', { status: state, outcome: result.outcome, reward: result.grade?.reward ?? null });
    const manifest = {
      schema_version: SCHEMA_VERSION, run_id: runId, start_at: started, end_at: new Date().toISOString(),
      duration_ms: Math.ceil(performance.now() - startClock), status: state, ...result,
      reward: result.grade?.reward ?? null, strict_pass: result.grade?.strict_pass ?? null,
      redaction_policy_version: REDACTION_VERSION,
      artifact_sha256: {
        'trajectory.jsonl': hash(readFileSync(eventsPath, 'utf8')),
        'operator/probes.json': hash(evidenceText),
      },
    };
    validateRun(manifest, readFileSync(eventsPath, 'utf8'));
    const temporary = join(directory, 'manifest.pending.json');
    writeFileSync(temporary, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(temporary, join(directory, 'manifest.json'));
    finalized = manifest;
    return manifest;
  }

  return { event, transition, finalize, directory, evidenceDir, status: () => state };
}

export function validateRun(manifest, contents) {
  check(manifest.schema_version === SCHEMA_VERSION && hash(contents) === manifest.artifact_sha256['trajectory.jsonl'],
    'invalid_trajectory', 'Trajectory version or checksum mismatch.');
  check(GRADED_OUTCOMES.has(manifest.outcome) || AWAITING.has(manifest.outcome),
    'invalid_trajectory', 'Unknown terminal outcome.');
  check(GRADED_OUTCOMES.has(manifest.outcome) === (manifest.grade !== null),
    'invalid_trajectory', 'Grade presence disagrees with the outcome.');
  const expectedStatus = manifest.outcome === 'agent_timeout' ? 'TIMED_OUT' :
    manifest.outcome === 'canceled' ? 'CANCELED' : AWAITING.has(manifest.outcome) ? 'INFRA_ERROR' : 'COMPLETED';
  check(manifest.status === expectedStatus, 'invalid_trajectory', 'Status and outcome disagree.');
  if (manifest.grade !== null) validateGrade(manifest.grade);
  check(manifest.reward === (manifest.grade?.reward ?? null) &&
    manifest.strict_pass === (manifest.grade?.strict_pass ?? null),
  'invalid_trajectory', 'Manifest contradicts its grade.');
  const events = contents.trimEnd().split('\n').map((line) => JSON.parse(line));
  const ids = new Set();
  const calls = new Map();
  const consumed = new Set();
  const spans = new Map();
  let clock = 0;
  let lifecycle = 'QUEUED';
  for (const [index, event] of events.entries()) {
    check(event.schema_version === SCHEMA_VERSION && event.run_id === manifest.run_id && event.seq === index + 1 &&
      typeof event.event_id === 'string' && !ids.has(event.event_id) && KINDS.includes(event.kind) &&
      typeof event.timestamp === 'string' && Number.isFinite(Date.parse(event.timestamp)) &&
      Number.isInteger(event.monotonic_offset_ms) && event.monotonic_offset_ms >= clock &&
      event.producer === 'controller' && event.payload !== null && typeof event.payload === 'object' &&
      JSON.stringify(redact(event.payload)) === JSON.stringify(event.payload),
    'invalid_trajectory', 'Event identity, order, scope or redaction is invalid.');
    ids.add(event.event_id);
    clock = event.monotonic_offset_ms;
    if (event.kind === 'execution') {
      const { span_id, parent_span_id, previous_span_id, operation, component, status, source } = event.payload;
      const prior = spans.get(span_id);
      check(/^span-\d+$/.test(span_id) && typeof operation === 'string' && typeof component === 'string' &&
        ['running', 'complete', 'failed', 'timeout', 'unavailable'].includes(status) &&
        typeof source?.id === 'string' && /^[a-f0-9]{64}$/.test(source.revision) &&
        (!parent_span_id || spans.has(parent_span_id)) && (!previous_span_id || spans.has(previous_span_id)) &&
        (!prior || prior.status === 'running' && status !== 'running' && prior.operation === operation &&
          prior.component === component && prior.parent_span_id === parent_span_id),
      'invalid_trajectory', 'Invalid execution span.');
      spans.set(span_id, event.payload);
    }
    if (event.kind === 'state_changed') {
      check(event.payload.from === lifecycle && TRANSITIONS[lifecycle].includes(event.payload.to),
        'invalid_trajectory', 'Invalid lifecycle transition.');
      lifecycle = event.payload.to;
    }
    if (event.kind === 'tool_requested') {
      check(!calls.has(event.payload.call_id) && !consumed.has(event.payload.call_id) && typeof event.payload.call_id === 'string',
        'invalid_trajectory', 'Duplicate or invalid tool call.');
      calls.set(event.payload.call_id, event.payload.name);
    }
    if (event.kind === 'tool_result') {
      check(calls.get(event.payload.call_id) === event.payload.name && calls.delete(event.payload.call_id),
        'invalid_trajectory', 'Orphan or mismatched tool result.');
      consumed.add(event.payload.call_id);
    }
    check(event.kind !== 'run_completed' || index === events.length - 1, 'invalid_trajectory', 'Early final event.');
  }
  const last = events.at(-1);
  check((calls.size === 0 || AWAITING.has(manifest.outcome) || manifest.outcome === 'agent_timeout') &&
    lifecycle === manifest.status && last?.kind === 'run_completed' && last.payload.outcome === manifest.outcome &&
    last.payload.status === manifest.status && last.payload.reward === manifest.reward,
  'invalid_trajectory', 'Terminal evidence is invalid.');
  return events;
}

