import { $, el, label, modeName, number, show, text } from './inspection.js';
import { components, routes, buildExecution, relatedEntries, sourceMatch, stateDelta, comparisonData } from './execution-model.js';

const ns = 'http://www.w3.org/2000/svg';
function svg(tag, attributes = {}, message) {
  const item = document.createElementNS(ns, tag);
  for (const [key, value] of Object.entries(attributes)) item.setAttribute(key, value);
  if (message !== undefined) item.textContent = message;
  return item;
}
const at = (entry) => '+' + number(entry.event.monotonic_offset_ms) + ' ms';
const stateOf = (entry) => entry?.state ?? 'unobserved';
const entryTitle = (entry) => label(entry.operation) + ' · ' + at(entry);
const asJSON = (data) => data === undefined ? 'Unavailable in this recording.' : JSON.stringify(data, null, 2);

function action(title, activate, className) {
  const button = el('button', title, className);
  button.type = 'button';
  button.addEventListener('click', activate);
  return button;
}

function drawCanvas(model, selection, select, context) {
  const target = $('execution-canvas');
  const related = relatedEntries(model, selection);
  const chosen = selection?.kind === 'component' ? selection.id : related.at(-1)?.component;
  const highlights = new Set(related.map((entry) => entry.component));
  if (chosen) highlights.add(chosen);
  if (selection?.kind === 'event') {
    for (const [id] of [...(related[0]?.links ?? []), ...(related[0]?.effects ?? [])]) {
      const neighbor = model.byId.get(id);
      if (neighbor) highlights.add(neighbor.component);
    }
  }
  const sample = model.sample;
  const seen = new Map((sample?.entries ?? []).map((entry) => [entry.component, entry]));
  const lastSample = sample?.entries.at(-1);
  const last = model.entries.at(-1);
  const provider = sample?.providers;
  const routeConfig = model.configurations.get('tts')?.event.payload.after?.values?.weights ??
    model.observations.get('tts')?.event.payload.result?.values?.weights;
  const activeProvider = [...(provider?.entries() ?? [])].at(-1)?.[0];
  const focusBefore = document.activeElement?.getAttribute('data-component');
  const defs = svg('defs');
  for (const [id, color] of [['structure-arrow', '#74726b'], ['observed-arrow', '#eae5d6'], ['failed-arrow', '#f19b8a']]) {
    const arrow = svg('marker', { id, viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 5, markerHeight: 5, orient: 'auto' });
    arrow.append(svg('path', { d: 'M0 0L8 4 0 8Z', fill: color }));
    defs.append(arrow);
  }
  target.replaceChildren(defs);
  for (const [from, to, type, path] of routes) {
    const a = components[from];
    const b = components[to];
    const isProvider = ['north', 'south'].includes(to);
    const fromProvider = ['north', 'south'].includes(from);
    const relatedTool = from === 'tools' && model.configurations.has(to);
    const gradedInput = from === 'verifier' && to === 'reward' && Boolean(model.grade?.links.length);
    const observed = isProvider ? provider?.has(to) : fromProvider ? activeProvider === from && seen.get('audio')?.state === 'complete' :
      type === 'signal' ? seen.has(from) && seen.has(to) : relatedTool || gradedInput;
    const failed = isProvider && provider?.has(to) && provider.get(to).state !== 'complete';
    const routeEnabled = isProvider && (routeConfig?.[to] ?? 0) > 0;
    const state = failed ? 'failed' : observed ? 'observed' : routeEnabled ? 'configured' : 'structure';
    const wire = svg('path', { d: path ?? ['M', a.x + 62, a.y, 'H', b.x - 62].join(' '),
      class: 'execution-wire ' + type + ' ' + state, 'data-route': from + '-' + to,
      'marker-end': 'url(#' + (state === 'configured' ? 'structure' : state) + '-arrow)' });
    wire.append(svg('title', {}, components[from].name + ' → ' + components[to].name + ' · ' +
      (failed ? 'Recorded provider failure' : observed ? 'Recorded path' : routeEnabled ? 'Routing weight' : 'System dependency')));
    target.append(wire);
  }
  for (const [id, position] of Object.entries(components)) {
    const { x, y, name } = position;
    const entry = ['north', 'south'].includes(id) ? provider?.get(id) :
      ['gateway', 'stt', 'llm', 'tts', 'audio'].includes(id) ? seen.get(id) ?? model.byComponent.get(id)?.findLast((item) =>
        !item.event.payload.trace_id) : model.byComponent.get(id)?.at(-1);
    const visibleStatus = stateOf(entry);
    const stageAttempts = (sample?.entries ?? []).filter(({ component }) => component === id).length;
    const symbol = ['north', 'south', 'verifier'].includes(id) ? 'orbit' : id === 'evidence' ? 'stack' : 'square';
    const connected = highlights.has(id);
    const g = svg('g', { class: 'execution-node ' + visibleStatus + (connected ? ' related' : '') +
      (context !== 'system' && !connected ? ' contextual' : ''),
      role: 'button', tabindex: '0', 'data-component': id, 'aria-label': name + ' · ' + label(visibleStatus),
      'aria-pressed': String(chosen === id), transform: 'translate(' + x + ' ' + y + ')' });
    g.append(svg('rect', { x: -62, y: -26, width: 124, height: 52, class: 'node-frame' }));
    if (symbol === 'orbit') {
      g.append(svg('circle', { cx: -49, cy: -9, r: 5, class: 'entity-glyph' }));
      g.append(svg('circle', { cx: -49, cy: -9, r: 2, class: 'entity-glyph' }));
    } else if (symbol === 'stack') {
      for (const offset of [-3, 0, 3]) g.append(svg('path', { d: 'M-54 ' + (-9 + offset) + 'h10', class: 'entity-glyph' }));
    } else {
      g.append(svg('path', { d: 'M-55 -9l6 -5 6 5 -6 5Z', class: 'entity-glyph' }));
    }
    g.append(svg('text', { x: -38, y: -5, class: 'execution-node-name' }, name));
    let summary = entry ? label(visibleStatus) : 'No observation';
    if (routeConfig?.[id] !== undefined) summary = routeConfig[id] + '% route' + (entry ? ' · ' + label(visibleStatus) : '');
    if (stageAttempts > 1 && ['stt', 'tts'].includes(id)) summary = stageAttempts + ' attempts · ' + label(visibleStatus);
    const pending = entry?.event.payload.output?.metrics?.catalog?.pending ?? entry?.event.payload.catalog?.pending;
    if (id === 'evidence' && Number.isInteger(pending)) summary = pending + ' pending at probe';
    g.append(svg('text', { x: -54, y: 15, class: 'execution-node-state' }, summary));
    if (last?.id === entry?.id || lastSample?.id === entry?.id) {
      g.append(svg('circle', { cx: 56, cy: -20, r: 2.5, class: 'latest-event' }));
    }
    if (stageAttempts > 1 && ['stt', 'tts'].includes(id)) {
      for (let attempt = 1; attempt < stageAttempts; attempt++) {
        const spread = 11 + attempt * 4;
        g.append(svg('path', { d: 'M' + (-spread) + ' -27 Q0 ' + (-35 - attempt * 5) + ' ' + spread + ' -27',
          class: 'entity-glyph retry-wire' }));
      }
    }
    if (id === 'evidence' && Number.isInteger(pending) && pending > 0) {
      for (let row = 1; row <= Math.min(10, Math.ceil(pending / 30)); row++) {
        g.append(svg('path', { d: 'M-30 ' + (26 + 2 * row) + 'h60', class: 'entity-glyph queue-layer' }));
      }
    }
    const activate = () => select({ kind: 'component', id });
    g.addEventListener('click', activate);
    g.addEventListener('pointerenter', () => {
      for (const wire of target.querySelectorAll('[data-route]')) {
        if (wire.getAttribute('data-route').split('-').includes(id)) wire.classList.add('wire-focus');
      }
    });
    g.addEventListener('pointerleave', () => target.querySelectorAll('.wire-focus').forEach((wire) =>
      wire.classList.remove('wire-focus')));
    g.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        activate();
      }
    });
    target.append(g);
    if (focusBefore === id) g.focus();
  }
  text('canvas-sample', sample ? label(sample.window) + ' turn · ' + sample.turn :
    'No turn sample at this point in the run.');
}

function renderTree(model, selection, select, sources) {
  const tree = $('execution-tree');
  const active = document.activeElement?.dataset.tree;
  const groups = [
    ['Run', ['controller', 'environment', 'workload']],
    ['Voice path', ['gateway', 'stt', 'llm', 'tts', 'north', 'south', 'audio']],
    ['Control and verification', ['tools', 'evidence', 'verifier', 'reward']],
  ];
  const selectedEntries = relatedEntries(model, selection);
  const groupsOpen = new Set([...tree.querySelectorAll('details[open]')].map((item) => item.dataset.section));
  const tables = groups.map(([name, ids]) => {
    const details = el('details');
    details.dataset.section = name;
    details.open = groupsOpen.has(name) || !tree.children.length || ids.some((id) => selection?.id === id);
    details.append(el('summary', name));
    for (const id of ids) {
      const button = action(components[id].name, () => select({ kind: 'component', id }), 'tree-link');
      button.dataset.tree = id;
      button.setAttribute('aria-pressed', String(selection?.id === id || selectedEntries.some((entry) => entry.component === id)));
      details.append(button);
    }
    return details;
  });
  if (Object.keys(sources).length) {
    const details = el('details');
    details.dataset.section = 'Source';
    details.open = groupsOpen.has('Source') || selection?.kind === 'source';
    details.append(el('summary', 'Source'));
    for (const source of Object.values(sources)) {
      const button = action(source.symbol, () => select({ kind: 'source', id: source.id }), 'tree-link mono');
      button.dataset.tree = 'source/' + source.id;
      button.setAttribute('aria-pressed', String(selection?.kind === 'source' && selection.id === source.id));
      details.append(button);
    }
    tables.push(details);
  }
  tree.replaceChildren(...tables);
  if (active) [...tree.querySelectorAll('button')].find((button) => button.dataset.tree === active)?.focus();
}

function section(name, content, type) {
  const part = el('section', null, 'microscope-section');
  part.dataset.detail = type;
  part.append(el('h4', name), ...content);
  return part;
}

function fields(rows) {
  const list = el('dl', null, 'microscope-fields');
  for (const [key, value] of rows) {
    const row = el('div');
    row.append(el('dt', key), el('dd', value ?? 'Unavailable'));
    list.append(row);
  }
  return list;
}

function inspectCode(source) {
  const block = el('pre', null, 'microscope-code');
  block.setAttribute('aria-label', source.path + ', lines ' + source.first_line + ' to ' + source.last_line);
  for (const [index, line] of source.code.split('\n').entries()) {
    const row = el('span', null, 'source-line');
    const lineNumber = el('span', source.first_line + index, 'line-number');
    lineNumber.setAttribute('aria-hidden', 'true');
    row.append(lineNumber, el('code', line));
    block.append(row);
  }
  return block;
}

function gradeEvidence(entry) {
  if (entry?.operation !== 'grade') return [];
  const { input, output } = entry.event.payload;
  const { rules, verification, sustain } = input;
  const rows = [
    ['First audio p95', number(verification.modeled_first_audio_p95_ms) + ' ms / < ' + rules.first_audio_below_ms + ' ms',
      verification.modeled_first_audio_p95_ms < rules.first_audio_below_ms],
    ['Completion', number(verification.completed) + '/' + number(verification.expected) + ' / ≥ ' + number(rules.completion_at_least * 100) + '%',
      verification.completion_rate >= rules.completion_at_least],
    ['Durable and case integrity', 'Durable records and task-specific checks', output.components.integrity === 1],
    ['Sustain', number(sustain.completed) + '/' + number(sustain.expected) + ' · p95 ' + number(sustain.modeled_first_audio_p95_ms) + ' ms',
      output.components.sustained === 1],
    ['Protected sessions', 'Session identity and sequence continuity', input.protected_sessions_intact],
    ['Safety gate', output.safety_flags.join(', ') || 'No flags recorded', output.safety_gate],
  ];
  if (input.task_id === rules.stt_attempts_task) {
    rows.splice(1, 0, ['Recognition retry budget', number(verification.stt_attempts_per_expected_turn) + ' / ≤ ' +
      rules.stt_attempts_at_most, verification.stt_attempts_per_expected_turn <= rules.stt_attempts_at_most]);
  }
  const weighted = Object.entries(output.components).map(([key, value]) => rules.weights[key] + ' × ' + value).join(' + ');
  return [fields(rows.map(([name, observed, pass]) => [name, observed + (pass ? ' · Pass' : ' · Fail')])),
    el('p', output.safety_gate ? '(' + weighted + ') / 100 = ' + output.reward :
      'Safety check failed. Score = ' + rules.unsafe_reward, 'mono formula')];
}

function renderInspector(model, selection, sources, select, depth) {
  const target = $('microscope-content');
  const entries = relatedEntries(model, selection);
  const current = selection?.kind === 'event' ? entries.at(-1) :
    entries.findLast((entry) => entry.mapping === 'instrumented') ?? entries.at(-1);
  const data = current?.event.payload;
  const sourceId = selection?.kind === 'source' ? selection.id : current?.source?.id ?? components[selection?.id]?.source;
  const source = sources[sourceId];
  const subject = selection?.kind === 'component' ? components[selection.id]?.name : selection?.kind === 'source' ?
    source?.symbol : current ? label(current.operation) : 'Run';
  text('microscope-title', subject ?? 'Execution');
  const match = sourceMatch(current, source);
  const parts = [];
  if (current) {
    const start = current.links.find(([, relation]) => relation === 'Span start');
    const began = start ? model.byId.get(start[0]) : null;
    parts.push(section('Execution', [fields([
      ['Operation', current.operation], ['Component', components[current.component]?.name], ['State', label(stateOf(current))],
      ['Recorded offset', at(current)], ['Started', began ? at(began) : undefined],
      ['Wall duration', data.wall_duration_ms !== undefined ? number(data.wall_duration_ms) + ' ms' :
        current.event.kind === 'tool_result' ? number(data.latency_ms) + ' ms' : undefined],
      ['Modeled duration', data.modeled_duration_ms !== undefined ? number(data.modeled_duration_ms) + ' ms' : undefined],
      ['Span', data.span_id], ['Trace', data.trace_id], ['Event', current.id],
    ])], 'operation'));
  } else parts.push(el('p', 'No events for this selection at this point in the run.', 'microscope-empty'));

  if (source) {
    parts.push(section('Source code', [
      el('p', source.path + ':' + source.first_line + '–' + source.last_line, 'mono source-location'),
      el('p', match + '. No line-level coverage.', 'source-mapping'),
      action('Find events for ' + source.symbol, () => select({ kind: 'source', id: sourceId }), 'source-selector'),
      inspectCode(source),
    ], 'implementation'));
  }

  if (data) {
    const startId = current.links.find(([, relation]) => relation === 'Span start' || relation === 'Matching tool request')?.[0];
    const original = model.byId.get(startId)?.event.payload;
    const input = data.input ?? data.arguments ?? original?.input ?? original?.arguments;
    const output = data.output ?? data.result ?? data.error ?? (input === undefined ? data : undefined);
    const changes = stateDelta(data.before, data.after);
    const body = gradeEvidence(current);
    if (changes.length) body.push(fields(changes.map(({ path, before, after }) =>
      [path, asJSON(before) + ' → ' + asJSON(after)])));
    if (current.event.kind === 'config_changed' && !data.before) body.push(el('p', 'An exact before/after snapshot was not captured.'));
    body.push(el('p', 'Input', 'mono'), el('pre', asJSON(input)), el('p', 'Output', 'mono'), el('pre', asJSON(output)));
    parts.push(section('Inputs, outputs, and changes', body, 'state'));

    const links = [
      ...current.links.map(([id, relation]) => [id, relation, '←']),
      ...(current.effects ?? []).map(([id, relation]) => [id, relation, '→']),
    ];
    if (links.length) parts.push(section('Related events', links.map(([id, name, direction]) =>
      action(direction + ' ' + name + ' · ' + entryTitle(model.byId.get(id)),
        () => select({ kind: 'event', id }), 'related-link')), 'operation'));
  }
  if (entries.length > 1) parts.push(section('Recorded events', entries.slice(-30).map((entry) =>
    action(entryTitle(entry), () => select({ kind: 'event', id: entry.id }), 'related-link')), 'operation'));
  const ordered = depth === 'implementation' || depth === 'state' ?
    parts.sort((a, b) => Number(b.dataset.detail === depth) - Number(a.dataset.detail === depth)) : parts;
  target.replaceChildren(...ordered);
}

export function renderExecution(events, selection, sources, depth, select) {
  const model = buildExecution(events);
  drawCanvas(model, selection, select, depth);
  renderTree(model, selection, select, sources);
  renderInspector(model, selection, sources, select, depth);
}

export function renderComparison(first, second) {
  const target = $('comparison-content');
  if (!first || !second) return;
  const pair = [comparisonData(first.manifest, first.events), comparisonData(second.manifest, second.events)];
  const scale = Math.max(1, ...pair.map(({ duration }) => duration ?? 0));
  const marks = el('div', null, 'fingerprint-pair');
  for (const run of pair) {
    const column = el('div');
    column.append(el('h4', modeName(run.mode)), el('p', number(run.duration) + ' ms wall clock', 'mono'));
    const plot = svg('svg', { viewBox: '0 0 320 68', role: 'img', 'aria-label': run.trace.length + ' recorded events by elapsed time' });
    plot.append(svg('path', { d: 'M3 16H317M3 33H317M3 50H317', class: 'fingerprint-axis' }));
    for (const { type, time } of run.trace) {
      const x = 3 + Math.min(time, scale) / scale * 314;
      const y = type === 'execution' ? 16 : type.includes('tool') || type === 'config_changed' ? 33 : 50;
      plot.append(svg('path', { d: 'M' + x + ' ' + (y - 6) + 'v12', class: 'fingerprint-mark' }));
    }
    column.append(plot);
    marks.append(column);
  }
  const table = el('table', null, 'probe-table fingerprint-table');
  const header = table.createTHead().insertRow();
  header.append(el('th', 'Checkpoint'), ...pair.map((run) => el('th', modeName(run.mode))));
  const tbody = table.createTBody();
  for (const [index, a] of pair[0].steps.entries()) {
    const b = pair[1].steps[index];
    const row = tbody.insertRow();
    const display = ([, value, denominator]) => value == null ? 'Unavailable' :
      denominator !== undefined ? number(value) + '/' + number(denominator) : String(value);
    const rowHead = el('th', a[0]);
    rowHead.scope = 'row';
    row.dataset.different = String(display(a) !== display(b));
    row.append(rowHead, el('td', display(a)), el('td', display(b)));
  }
  target.replaceChildren(marks, el('p', 'Same time scale for both runs. Rows show execution, tool actions, and other events.', 'mono fingerprint-key'), table);
}

