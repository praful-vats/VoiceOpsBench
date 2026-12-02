export const components = {
  controller: { name: 'Scenario', source: 'controller', x: 82, y: 63 },
  environment: { name: 'Environment', source: 'initialize', x: 265, y: 63 },
  workload: { name: 'Workload', source: 'workload', x: 447, y: 63 },
  tools: { name: 'Tool gateway', source: 'tools', x: 760, y: 63 },
  gateway: { name: 'Call input', source: 'ingest', x: 82, y: 214 },
  stt: { name: 'Speech recognition', source: 'provider', x: 230, y: 214 },
  llm: { name: 'Response model', source: 'pipeline', x: 378, y: 214 },
  tts: { name: 'Speech synthesis', source: 'provider', x: 526, y: 214 },
  north: { name: 'North', source: 'routing', x: 685, y: 162 },
  south: { name: 'South', source: 'routing', x: 685, y: 266 },
  audio: { name: 'Audio output', source: 'pipeline', x: 849, y: 214 },
  evidence: { name: 'Stored turns', source: 'assess', x: 265, y: 365 },
  verifier: { name: 'Verifier', source: 'probe', x: 526, y: 365 },
  reward: { name: 'Score', source: 'reward', x: 849, y: 365 },
};

export const routes = [
  ['controller', 'environment', 'control'], ['controller', 'workload', 'control', 'M82 37V15H447V37'],
  ['workload', 'gateway', 'control', 'M447 89V117H82V188'],
  ['tools', 'tts', 'control', 'M760 89V117H526V188'],
  ['gateway', 'stt', 'signal'], ['stt', 'llm', 'signal'], ['llm', 'tts', 'signal'],
  ['tts', 'north', 'signal', 'M588 214H606V162H623'], ['tts', 'south', 'signal', 'M588 214H606V266H623'],
  ['north', 'audio', 'signal', 'M747 162H767V214H787'], ['south', 'audio', 'signal', 'M747 266H767V214H787'],
  ['gateway', 'evidence', 'control', 'M82 240V365H203'],
  ['audio', 'verifier', 'control', 'M849 240V310H526V339'],
  ['evidence', 'verifier', 'control'], ['verifier', 'reward', 'control'],
];

const componentForTool = ({ arguments: args, result }) => args?.service ?? result?.service ?? 'tools';
const idFor = (event) => event.event_id;

export function buildExecution(events) {
  const entries = [];
  const byId = new Map();
  const spans = new Map();
  const calls = new Map();
  const byComponent = new Map();
  const bySource = new Map();
  const observations = new Map();
  const configurations = new Map();
  const windows = new Map();
  let sample;
  let grade;

  function tag(entry, component, source, relation = 'associated') {
    entry.component = Object.hasOwn(components, component) ? component : 'tools';
    entry.source = entry.event.payload.source ?? (source ? { id: source } : null);
    entry.mapping = entry.event.payload.source ? 'instrumented' : relation;
  }

  for (const event of events) {
    const p = event.payload;
    const entry = { id: idFor(event), event, links: [], operation: p.operation ?? event.kind, state: p.status ?? p.to };
    byId.set(entry.id, entry);
    entries.push(entry);
    if (event.kind === 'execution') {
      tag(entry, p.component, p.source?.id);
      const span = spans.get(p.span_id);
      if (span) entry.links.push([span.id, 'Span start']);
      const parent = spans.get(p.parent_span_id);
      if (parent) entry.links.push([parent.id, 'Parent operation']);
      const previous = spans.get(p.previous_span_id);
      if (previous) entry.links.push([previous.id, 'Recorded order in this turn']);
      spans.set(p.span_id, entry);
      if (p.operation === 'generate') sample = { turn: p.output.sample_turn, window: p.window, entries: [], providers: new Map() };
      if (p.trace_id && sample?.turn === p.trace_id) {
        sample.entries.push(entry);
        if (p.component === 'tts' && p.input?.provider) sample.providers.set(p.input.provider, entry);
      }
      if (p.operation === 'assess') windows.set(p.window, entry);
      if (p.operation === 'grade') {
        grade = entry;
        for (const window of ['verification', 'sustain']) {
          if (windows.has(window)) entry.links.push([windows.get(window).id, 'Recorded grader input']);
        }
      }
    } else if (event.kind === 'tool_requested') {
      tag(entry, 'tools', 'tools');
      entry.operation = p.name;
      calls.set(p.call_id, entry);
    } else if (event.kind === 'tool_result') {
      const request = calls.get(p.call_id);
      const mutation = configurations.get(p.result?.service);
      tag(entry, 'tools', p.name === 'get_metrics' && p.ok ? 'metrics' : 'tools');
      entry.operation = p.name;
      entry.state = p.ok ? 'complete' : 'failed';
      if (request) entry.links.push([request.id, 'Matching tool request']);
      if (p.ok && p.name === 'inspect_config' && p.result?.service) observations.set(p.result.service, entry);
      if (mutation?.event.payload.call_id === p.call_id) entry.links.push([mutation.id, 'Matching recorded mutation']);
    } else if (event.kind === 'config_changed') {
      tag(entry, p.service, 'mutation');
      const request = calls.get(p.call_id);
      const read = observations.get(p.service);
      if (request) entry.links.push([request.id, 'Tool invocation that wrote this revision']);
      if (read) entry.links.push([read.id, 'Earlier recorded configuration read']);
      entry.state = 'complete';
      configurations.set(p.service, entry);
    } else if (event.kind === 'metric_sample') {
      tag(entry, 'evidence', 'assess');
      entry.state = 'complete';
      const observed = windows.get(p.window);
      if (observed) entry.links.push([observed.id, 'Matched verifier observation']);
      windows.set(p.window, entry);
    } else if (event.kind.startsWith('verification')) {
      tag(entry, event.kind === 'verification_finished' ? 'reward' : 'verifier',
        event.kind === 'verification_finished' ? 'reward' : 'probe');
      if (grade && event.kind === 'verification_finished') entry.links.push([grade.id, 'Recorded grade calculation']);
      entry.state = event.kind === 'verification_finished' ? 'complete' : 'running';
    } else {
      tag(entry, 'controller', 'controller');
    }
    if (!byComponent.has(entry.component)) byComponent.set(entry.component, []);
    byComponent.get(entry.component).push(entry);
    if (entry.source) {
      if (!bySource.has(entry.source.id)) bySource.set(entry.source.id, []);
      bySource.get(entry.source.id).push(entry);
    }
  }
  const data = { entries, byId, byComponent, bySource, windows, configurations, observations, sample, grade };
  for (const entry of entries) {
    for (const [id, name] of entry.links) {
      const target = byId.get(id);
      (target.effects ??= []).push([entry.id, name]);
    }
  }
  return data;
}

export function relatedEntries(model, selection) {
  if (selection?.kind === 'event') return [model.byId.get(selection.id)].filter(Boolean);
  if (selection?.kind === 'source') return model.bySource.get(selection.id) ?? [];
  if (selection?.kind === 'component' && ['north', 'south'].includes(selection.id)) {
    return (model.byComponent.get('tts') ?? []).filter((entry) => entry.event.payload.input?.provider === selection.id);
  }
  return model.byComponent.get(selection?.id ?? 'controller') ?? [];
}

export function sourceMatch(entry, source) {
  if (!source) return 'Source unavailable';
  if (!entry?.source?.revision) return 'Associated function in the current source';
  return entry.source.revision === source.revision ?
    'The recorded source revision matches' : 'Showing the current source. It has changed since this run';
}

export function stateDelta(before, after) {
  const changes = [];
  function visit(path, a, b) {
    if (a === b) return;
    if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) visit(path ? path + '.' + key : key, a[key], b[key]);
    } else if (JSON.stringify(a) !== JSON.stringify(b)) changes.push({ path, before: a, after: b });
  }
  if (before && after) visit('', before, after);
  return changes;
}

export function comparisonData(run, events) {
  const model = buildExecution(events);
  const sample = (window) => {
    const entry = model.windows.get(window)?.event.payload;
    return entry?.metrics ?? entry?.output?.metrics ?? entry;
  };
  const actions = events.filter(({ kind }) => kind === 'tool_requested').map(({ payload }) => payload.name);
  return {
    identity: run.run_id, mode: run.mode, duration: run.duration_ms, reward: run.reward, outcome: run.outcome,
    trace: events.map(({ kind, payload, monotonic_offset_ms: time }) => ({ type: kind, component: payload.component, time })),
    steps: [
      ['Baseline', sample('baseline')?.completed, sample('baseline')?.expected],
      ['Tool calls', actions.join(' → ') || 'No tool call recorded'],
      ['Configuration writes', events.filter(({ kind }) => kind === 'config_changed').map(({ payload }) =>
        payload.service + ' r' + payload.revision).join(', ') || 'No write recorded'],
      ['Verification', sample('verification')?.completed, sample('verification')?.expected],
      ['Sustain', sample('sustain')?.completed, sample('sustain')?.expected],
      ['Score', run.reward],
    ],
  };
}

export function compatibleControls(a, b) {
  return a?.task_id === b?.task_id && a?.seed === b?.seed && a?.instance_sha256 === b?.instance_sha256 &&
    a?.environment_sha256 === b?.environment_sha256 && a?.grader_sha256 === b?.grader_sha256 &&
    Boolean(a?.grader_sha256) && Boolean(a?.environment_sha256) && Boolean(a?.instance_sha256);
}

