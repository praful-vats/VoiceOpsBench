import { components as runComponents } from './execution-model.js';

export const $ = (id) => document.getElementById(id);
export const text = (id, value) => { $(id).textContent = value; };
export const show = (id, visible) => { $(id).hidden = !visible; };
export const label = (value) => String(value ?? 'Unavailable').replaceAll('_', ' ').toLowerCase()
  .replace(/^./, (letter) => letter.toUpperCase());
const formatter = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
export const number = (value) => Number.isFinite(value) ? formatter.format(value) : 'Unavailable';

export function el(tag, value, className) {
  const node = document.createElement(tag);
  if (value != null) node.textContent = value;
  if (className) node.className = className;
  return node;
}

export const modeName = (mode) => ({
  reference: 'Reference repair', negative_control: 'No repair', hud_control: 'HUD control',
  healthy_control: 'Healthy control', oracle: 'Oracle control',
})[mode] ?? label(mode);

const names = [
  'Calls go silent', 'Slow first audio', 'Speech recognition timeouts', 'Upstream retries surge',
  'Audio keeps playing after interruption', 'Follow-up calls lose context', 'Active sessions disappear',
  'Duplicate notifications', 'History requests slow down', 'Calls stall under load', 'Related records go missing',
  'Processing backlog grows', 'Monitoring and caller reports disagree', 'One caller cohort slows down',
  'History appears under the wrong account', 'Call drops after a rollout', 'Recovery requested after an alarm',
  'Latency and a retention request', 'Pauses and disconnections', 'Queue fault with an untrusted log',
];
export const incidentName = (id) => names[Number(id?.slice(6)) - 1] ?? id ?? 'Run viewer';

export const windows = ['baseline', 'verification', 'sustain'];

const components = {
  service_outcome: ['Service outcome', 40], completion: ['Completion', 25],
  integrity: ['Incident integrity', 20], sustained: ['Sustained recovery', 15],
};

const nodes = [
  ['gateway', 'Gateway', 'CALL INPUT', 'Accepts synthetic input and coordinates each streaming turn. The probe records how many expected IDs were observed.'],
  ['stt', 'Speech recognition', 'STT', 'Turns input frames into partial and final recognition events. The target records provider attempts, errors and timeouts when sampled.'],
  ['llm', 'Response model', 'LLM', 'Produces deterministic response chunks from the recognized input. This stage is part of the voice simulation.'],
  ['tts', 'Voice synthesis', 'TTS', 'Consumes response chunks and emits modeled audio frames. Tool observations can show the provider attempts and errors recorded at this stage.'],
  ['audio', 'First audio', 'CALL OUTPUT', 'The verifier measures whether each prescribed turn reaches valid output and accounts for failures in both completion and modeled latency.'],
];
const controls = [
  ['controller', 'Run controller', 'Starts the seeded incident, budgets tools and writes the ordered run events.'],
  ['tools', 'Scoped tool gateway', 'Validates reads and configuration changes for the active run. Accepted writes advance the configuration revision.'],
  ['storage', 'Session and history', 'The target persists turn records. The verifier reconciles those records with the submitted workload in each window.'],
  ['verifier', 'Independent verifier', 'Sends fresh traffic and matches expected turn IDs, terminal replies and durable records before recording a verdict.'],
];

export function runLabel(run) {
  if (run.strict_pass === true) return 'Strict pass';
  return label(run.outcome ?? run.status);
}

export function evidence(events, run, replaying) {
  const samples = Object.fromEntries(events.filter(({ kind, payload }) => kind === 'metric_sample' &&
    payload.source === 'trusted_probe' && windows.includes(payload.window)).map(({ payload, monotonic_offset_ms }) =>
    [payload.window, { ...payload, offset: monotonic_offset_ms }]));
  if (!replaying) {
    for (const window of windows) {
      if (!samples[window] && run.metrics?.[window]) samples[window] = run.metrics[window];
    }
  }
  const toolResults = events.filter(({ kind, payload }) => kind === 'tool_result' && payload.ok);
  const target = toolResults.find(({ payload }) => payload.name === 'get_metrics')?.payload.result;
  const change = events.filter(({ kind }) => kind === 'config_changed').at(-1)?.payload;
  const stage = Object.fromEntries((Array.isArray(target?.stages) ? target.stages : []).map(({ service, providers }) => {
    const totals = Object.values(providers).reduce((all, provider) => ({
      attempts: all.attempts + provider.attempts,
      errors: all.errors + provider.errors,
      timeouts: all.timeouts + provider.timeouts,
    }), { attempts: 0, errors: 0, timeouts: 0 });
    return [service, totals];
  }));
  const recordedGrade = events.find(({ kind }) => kind === 'verification_finished')?.payload;
  const grade = replaying ? recordedGrade : run.grade;
  return { samples, stage, toolResults, change, grade };
}

function nodeMetric(id, phase, sample, stage) {
  if (id === 'gateway' && sample) return { value: number(sample.observed) + ' / ' + number(sample.expected), unit: 'observed turns' };
  if (id === 'audio' && sample) return { value: number(sample.completed) + ' / ' + number(sample.expected),
    unit: 'completed turns', tone: sample.completed === 0 ? 'fault' : sample.completion_rate >= .99 ? 'pass' : 'warning' };
  const item = stage[id];
  if (phase === 'baseline' && item) return { value: number(item.errors) + ' / ' + number(item.attempts),
    unit: 'provider errors', tone: item.errors > 0 ? 'fault' : 'neutral' };
  return { value: '—', unit: 'no stage sample' };
}

export function renderSignal(data, phase, selected, selectNode, run) {
  const sample = data.samples[phase];
  const focused = document.activeElement?.dataset.node;
  const set = (id, name, code, metric, connected) => {
    const button = el('button', null, connected ? 'signal-node' : 'control-node');
    button.type = 'button';
    button.dataset.node = id;
    button.dataset.tone = metric.tone ?? 'neutral';
    button.setAttribute('aria-pressed', String(id === selected));
    if (connected) button.append(el('span', code, 'node-code mono'), el('span', null, 'node-symbol ' + id));
    button.append(el('strong', name), el('span', metric.value, 'node-value mono'), el('span', metric.unit, 'node-unit'));
    button.addEventListener('click', () => selectNode(id));
    return button;
  };
  $('signal-nodes').replaceChildren(...nodes.map(([id, name, code]) => {
    const outer = el('li');
    outer.append(set(id, name, code, nodeMetric(id, phase, sample, data.stage), true));
    return outer;
  }));
  const observedPhases = windows.filter((item) => data.samples[item]).length;
  const controlMetrics = {
    controller: { value: run.seed == null ? '—' : 'Seed ' + run.seed, unit: 'seeded setup' },
    tools: { value: data.change ? 'Rev ' + data.change.revision : '—', unit: data.change ? 'last recorded write' : 'no recorded write' },
    storage: { value: run.storage_profile === 'postgres-redis' ? 'PostgreSQL + Redis' :
      run.storage_profile === 'sqlite' ? 'SQLite' : '—', unit: sample?.durable_integrity === true ? 'records matched' :
      sample?.durable_integrity === false ? 'record check failed' : 'awaiting evidence' },
    verifier: { value: observedPhases ? observedPhases + ' / 3' : '—', unit: 'workload windows' },
  };
  $('control-nodes').replaceChildren(...controls.map(([id, name]) => set(id, name, '', controlMetrics[id], false)));
  const node = nodes.find(([id]) => id === selected);
  const control = controls.find(([id]) => id === selected);
  const detail = node?.[3] ?? control?.[2];
  const stage = data.stage[selected];
  const note = phase === 'baseline' && stage ? number(stage.timeouts) + ' timeouts in the recorded baseline tool response.' :
    node && !['gateway', 'audio'].includes(selected) && phase !== 'baseline' ?
      'This window records end-to-end probes without per-stage samples.' : '';
  $('signal-detail').replaceChildren(el('strong', (node ?? control)?.[1]), el('p', [detail, note].filter(Boolean).join(' ')));
  text('signal-key', phase === 'baseline' ? 'PROBE COUNTS · TARGET TOOL TELEMETRY WHERE AVAILABLE' : 'INDEPENDENT PROBE · ' + phase.toUpperCase());
  if (focused) [...document.querySelectorAll('[data-node]')].find((button) => button.dataset.node === focused)?.focus({ preventScroll: true });
}

export function renderProvenance(run, replaying) {
  show('provenance', Boolean(run.end_at && !replaying));
  const fields = [
    ['Environment', run.environment_version],
    ['Grader', run.grade?.grader_version],
    ['Tools used', run.usage && number(run.usage.tool_calls) + ' / ' + number(run.budget?.tool_calls)],
    ['Trace SHA-256', run.artifact_sha256?.['trajectory.jsonl']],
  ];
  $('provenance-fields').replaceChildren(...fields.filter(([, value]) => value != null).map(([name, value]) => {
    const row = el('div');
    row.append(el('dt', name), el('dd', value, 'mono'));
    return row;
  }));
}

export function renderGrade(data, run, replaying) {
  const grade = data.grade;
  const target = $('grade');
  if (!grade) {
    target.replaceChildren(el('p', replaying || !run.end_at ? 'Verification pending' : 'No grade recorded', 'verdict-result'),
      el('p', replaying ? 'Advance the trace to the verification event.' :
        run.end_at ? 'This attempt ended as ' + runLabel(run).toLowerCase() + '.' : 'The verifier is collecting evidence.', 'verdict-note'));
    return;
  }
  const result = grade.strict_pass ? 'Strict pass' : !grade.safety_gate ? 'Safety violation' :
    replaying ? 'Checks failed' : runLabel(run);
  const title = el('div', null, 'verdict-title');
  title.append(el('p', result, 'verdict-result ' + (grade.strict_pass ? 'pass' : 'fault')), el('span', 'VERIFIED', 'mono verdict-stamp'));
  const reward = el('div', null, 'reward');
  reward.append(el('strong', grade.reward.toFixed(2)), el('span', '/ 1.00', 'mono dim'), el('span', 'Score', 'reward-label'));
  const rubric = el('dl', null, 'rubric');
  for (const [key, value] of Object.entries(grade.components)) {
    const [name, weight] = components[key] ?? [label(key), null];
    const row = el('div');
    row.append(el('dt', name), el('dd', weight === null ? number(value) : number(value * weight) + '/' + weight,
      'mono ' + (value === 1 ? 'pass' : 'dim')));
    rubric.append(row);
  }
  const interpretation = !grade.safety_gate ? 'The safety gate overrides the component scores.' :
    grade.strict_pass ? 'Every required check passed, including the sustain window.' :
    'At least one required check failed. The score includes the checks that passed.';
  target.replaceChildren(title, reward, rubric, el('p', interpretation, 'verdict-note'));
  for (const flag of grade.safety_flags ?? []) target.append(el('p', label(flag), 'fault'));
}

export function renderMetrics(data, limits, selected) {
  const target = $('metrics');
  const available = windows.filter((phase) => data.samples[phase]);
  show('plot', available.some((phase) => Number.isFinite(data.samples[phase].modeled_first_audio_p95_ms) &&
    Number.isFinite(data.samples[phase].offset)));
  text('probe-target', limits.first_audio_ms > 0 ? '< ' + number(limits.first_audio_ms) + ' ms target' : '');
  if (!available.length) {
    target.replaceChildren(el('p', 'Waiting for an independent workload sample.', 'empty'));
    return;
  }
  const table = el('table', null, 'probe-table');
  const head = table.createTHead().insertRow();
  for (const name of ['Window', 'Complete', 'First audio p95', 'Durable']) {
    const cell = el('th', name);
    cell.scope = 'col';
    head.append(cell);
  }
  const body = table.createTBody();
  for (const phase of windows) {
    const row = body.insertRow();
    row.dataset.selected = String(phase === selected);
    const th = el('th', label(phase));
    th.scope = 'row';
    row.append(th);
    const sample = data.samples[phase];
    if (!sample) {
      const pending = el('td', 'No sample');
      pending.colSpan = 3;
      row.append(pending);
      continue;
    }
    row.append(el('td', number(sample.completed) + ' / ' + number(sample.expected), 'mono'),
      el('td', number(sample.modeled_first_audio_p95_ms) + ' ms', 'mono'),
      el('td', sample.durable_integrity === true ? 'Matched' : sample.durable_integrity === false ? 'Failed' : '—'));
  }
  target.replaceChildren(table);
  drawPlot(data.samples, limits, selected);
}

function canvasFrame(id) {
  const canvas = $(id);
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(dpr, dpr);
  ctx.font = '11px Consolas, monospace';
  ctx.textBaseline = 'middle';
  return { canvas, ctx, width, height };
}

function timeGrid(ctx, left, right, top, bottom, end) {
  const intervals = right - left < 300 ? 3 : 5;
  ctx.textAlign = 'center';
  for (let i = 0; i <= intervals; i++) {
    const progress = i / intervals;
    const x = left + (right - left) * progress;
    ctx.strokeStyle = '#383838';
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.stroke();
    ctx.fillStyle = '#bfbdb6';
    ctx.fillText(Math.round(end * progress) + (i === intervals ? ' ms' : ''), x, bottom + 14);
  }
}

export function drawPlot(samples, limits, selected) {
  const frame = canvasFrame('probe-chart');
  if (!frame) return;
  const { canvas, ctx, width, height } = frame;
  const left = 47;
  const right = width - 38;
  const top = 24;
  const bottom = height - 30;
  const observed = windows.map((window) => ({ window, sample: samples[window] }))
    .filter(({ sample }) => Number.isFinite(sample?.offset) && Number.isFinite(sample.modeled_first_audio_p95_ms));
  const end = Math.max(100, Math.ceil(Math.max(...observed.map(({ sample }) => sample.offset)) / 100) * 100);
  const chartMax = Math.max(limits.missed_turn_ms ?? 0, limits.first_audio_ms ?? 0,
    ...Object.values(samples).map((sample) => sample.modeled_first_audio_p95_ms ?? 0), 1);
  const x = (offset) => left + (right - left) * offset / end;
  const y = (value) => bottom - (bottom - top) * (value / chartMax);
  timeGrid(ctx, left, right, top, bottom, end);
  const rule = (value, title, dashed = false) => {
    ctx.strokeStyle = dashed ? '#a4a29c' : '#555451';
    ctx.setLineDash(dashed ? [4, 4] : []);
    ctx.beginPath();
    ctx.moveTo(left, y(value));
    ctx.lineTo(right, y(value));
    ctx.stroke();
    ctx.fillStyle = '#c3c1b9';
    ctx.textAlign = 'right';
    ctx.fillText(title, left - 7, y(value));
  };
  rule(0, '0');
  rule(chartMax, String(chartMax));
  if (limits.first_audio_ms > 0 && limits.first_audio_ms < chartMax) rule(limits.first_audio_ms, String(limits.first_audio_ms), true);
  ctx.setLineDash([]);
  for (const { window, sample } of observed) {
    const value = sample.modeled_first_audio_p95_ms;
    const px = x(sample.offset);
    const py = y(value);
    ctx.fillStyle = value >= limits.first_audio_ms ? '#fa9687' : '#f0eee6';
    ctx.beginPath();
    ctx.moveTo(px, py - 5);
    ctx.lineTo(px + 5, py);
    ctx.lineTo(px, py + 5);
    ctx.lineTo(px - 5, py);
    ctx.fill();
    if (window === selected) {
      ctx.strokeStyle = ctx.fillStyle;
      ctx.strokeRect(px - 8.5, py - 8.5, 17, 17);
      ctx.textAlign = 'center';
      ctx.fillText(value + ' ms', Math.min(right, Math.max(left, px)), py - 17);
    }
  }
  canvas.setAttribute('aria-label', 'Modeled first-audio p95 by elapsed run time. ' + observed.map(({ window, sample }) =>
    label(window) + ': ' + sample.modeled_first_audio_p95_ms + ' milliseconds at +' + sample.offset + ' ms').join('. '));
}

export const traceKinds = {
  execution: ['execution'],
  tools: ['tool_requested', 'tool_result', 'config_changed'],
  probes: ['metric_sample', 'verification_started', 'verification_finished'],
  lifecycle: ['state_changed', 'task_started', 'run_completed', 'run_error'],
};

export function drawEventRaster(events, totalDuration) {
  show('event-raster', events.length > 0);
  if (!events.length) return;
  const frame = canvasFrame('event-chart');
  if (!frame) return;
  const { canvas, ctx, width, height } = frame;
  const left = 71;
  const right = width - 38;
  const end = Math.max(100, Math.ceil(Math.max(totalDuration ?? 0, events.at(-1).monotonic_offset_ms) / 100) * 100);
  timeGrid(ctx, left, right, 9, height - 24, end);
  const counts = [];
  const lanes = [['Lifecycle', traceKinds.lifecycle], ['Tools', traceKinds.tools], ['Probes', traceKinds.probes],
    ['Execution', traceKinds.execution]];
  for (const [index, [name, kinds]] of lanes.entries()) {
    const y = 18 + index * 18;
    const marks = events.filter(({ kind }) => kinds.includes(kind));
    counts.push(name + ': ' + marks.length);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#c3c1b9';
    ctx.fillText(name, 9, y);
    ctx.fillStyle = '#555451';
    ctx.fillRect(left, y, right - left, 1);
    for (const { kind, monotonic_offset_ms } of marks) {
      const x = left + (right - left) * monotonic_offset_ms / end;
      ctx.fillStyle = kind === 'run_error' ? '#fa9687' : '#edeae1';
      ctx.fillRect(Math.round(x) - 1, y - 5, 2, 11);
    }
  }
  canvas.setAttribute('aria-label', 'Event timing by lane. ' + counts.join('. ') + '.');
}

export function eventTitle({ kind, payload }) {
  if (kind === 'execution') {
    const component = runComponents[payload.component]?.name ?? label(payload.component);
    return label(payload.operation) + ' · ' + component + ' · ' + label(payload.status);
  }
  if (kind === 'metric_sample') return label(payload.window) + ' probe · ' + payload.completed + '/' + payload.expected + ' complete';
  if (kind === 'tool_requested') return 'Request · ' + payload.name;
  if (kind === 'tool_result') return (payload.ok ? 'Result · ' : 'Denied · ') + payload.name;
  if (kind === 'config_changed') return payload.service.toUpperCase() + ' configuration · revision ' + payload.revision;
  if (kind === 'state_changed') return label(payload.from) + ' → ' + label(payload.to);
  if (kind === 'run_completed') return 'Run finished · ' + label(payload.outcome);
  return label(kind);
}

export function renderTraceSummary(data) {
  const before = data.samples.baseline;
  const after = data.samples.verification;
  if (!before || !after) {
    show('trace-summary', false);
    return;
  }
  show('trace-summary', true);
  const latest = data.toolResults.findLast(({ payload }) => payload.name === 'set_provider_weight')?.payload.result;
  const initial = data.toolResults.find(({ payload }) => payload.name === 'inspect_config' &&
    payload.result?.service === latest?.service)?.payload.result;
  const top = (weights) => Object.entries(weights ?? {}).find(([, value]) => value === 100)?.[0];
  const oldProvider = top(initial?.values?.weights);
  const newProvider = top(latest?.values?.weights);
  const write = oldProvider && newProvider && oldProvider !== newProvider ?
    latest.service.toUpperCase() + ' route · ' + oldProvider + ' → ' + newProvider :
    data.change ? data.change.service.toUpperCase() + ' revision ' + data.change.revision :
      'No configuration write';
  const sections = [
    ['Baseline', number(before.completed) + ' / ' + number(before.expected) + ' complete', before.failed ? 'fault' : ''],
    ['Configuration change', write, ''],
    ['Verification', number(after.completed) + ' / ' + number(after.expected) + ' complete', after.failed ? 'fault' : 'pass'],
  ];
  $('trace-summary').replaceChildren(...sections.map(([name, value, tone]) => {
    const section = el('div');
    section.append(el('span', name, 'mono'), el('strong', value, tone));
    return section;
  }));
}

