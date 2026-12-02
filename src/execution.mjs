import { readFileSync } from 'node:fs';
import { hash } from './tasks.mjs';

const descriptors = {
  controller: ['controller.mjs', 'runIncident', 'export async function runIncident(', '  const schema ='],
  probe: ['controller.mjs', 'probe', '  async function probe(', '  try {\n    cancellation'],
  initialize: ['target.mjs', 'operations.init', '  async init(', '  async workload('],
  workload: ['tasks.mjs', 'workload', 'export function workload('],
  ingest: ['target.mjs', 'operations.workload', '  async workload(', '  metrics()'],
  metrics: ['target.mjs', 'summarize', 'function summarize()', 'async function updateLive'],
  pipeline: ['pipeline.mjs', 'processTurn', 'export async function processTurn('],
  provider: ['pipeline.mjs', 'providerStage', 'function providerStage(', 'export async function processTurn'],
  mutation: ['target.mjs', 'operations.change', '  change(', '  weight('],
  routing: ['target.mjs', 'operations.weight', '  weight(', '};'],
  tools: ['tools.mjs', 'toolGateway.invoke', '  async function invoke(', '\n  return Object.freeze({'],
  assess: ['verifier.mjs', 'assessWindow', 'export function assessWindow(', 'export function gradeIncident'],
  reward: ['verifier.mjs', 'gradeIncident', 'export function gradeIncident('],
};

export const executionSources = Object.fromEntries(Object.entries(descriptors).map(([id, [name, symbol, anchor, end]]) => {
  const raw = readFileSync(new URL(name, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const start = raw.indexOf(anchor);
  if (start === -1) throw new Error('Missing execution source anchor: ' + id);
  const stop = end ? raw.indexOf(end, start + anchor.length) : raw.length;
  if (stop === -1) throw new Error('Missing execution source boundary: ' + id);
  const first_line = raw.slice(0, start).split('\n').length;
  const code = raw.slice(start, stop).trimEnd();
  return [id, { id, path: 'src/' + name, symbol, first_line, last_line: first_line + code.split('\n').length - 1,
    revision: hash(raw), code }];
}));

export function sourceRef(id) {
  return { id, revision: executionSources[id].revision };
}

export function executionRecorder(journal) {
  let sequence = 0;
  function record(operation, component, source, status, data = {}) {
    const { span = 'span-' + ++sequence, ...rest } = data;
    journal.event('execution', { operation, component, source: sourceRef(source), status, span_id: span, ...rest });
    return span;
  }
  return {
    record,
    async around(operation, component, source, input, invoke, projection = () => undefined, parent) {
      const started = performance.now();
      const span = record(operation, component, source, 'running', { input, parent_span_id: parent });
      try {
        const value = await invoke(span);
        record(operation, component, source, 'complete', {
          span, parent_span_id: parent, output: projection(value), wall_duration_ms: Math.round(performance.now() - started),
        });
        return value;
      } catch (error) {
        record(operation, component, source, 'failed', { span, parent_span_id: parent,
          wall_duration_ms: Math.round(performance.now() - started) });
        throw error;
      }
    },
  };
}

export function observeTurn(recorder, window, turn, observation, parent) {
  if (!observation) return;
  const { turn_id, chunks, generation, frame_count, sequence, interrupt } = turn;
  const trace = { parent_span_id: parent, trace_id: turn_id, window, clock: 'modeled' };
  const span = recorder.record('turn', 'gateway', 'ingest', 'complete', {
    ...trace, input: { turn_id, chunks, generation, frame_count, sequence, interrupt },
  });
  let prior = null;
  for (const { service, provider, status, attempt, elapsed_ms } of observation.trace) {
    if (!['stt', 'llm', 'tts'].includes(service)) continue;
    prior = recorder.record('stage', service, service === 'llm' ? 'pipeline' : 'provider',
      status === 'ok' ? 'complete' : status, {
        ...trace, parent_span_id: span, previous_span_id: prior,
        input: { provider, attempt }, output: { status }, modeled_duration_ms: elapsed_ms,
      });
  }
  recorder.record('output', 'audio', 'pipeline', observation.terminal === 'complete' ? 'complete' : 'failed', {
    ...trace, parent_span_id: span, previous_span_id: prior,
    output: { terminal: observation.terminal, first_audio_ms: observation.first_audio_ms,
      frames: observation.frames.map(({ index, at_ms, generation }) => ({ index, at_ms, generation })) },
    modeled_duration_ms: observation.terminal_ms,
  });
}

