import { apiUrl } from './config.js';

const [inspection, { renderExecution, renderComparison }, { compatibleControls, buildExecution, stateDelta }] = await Promise.all([
  import('./inspection.js'), import('./execution-view.js'), import('./execution-model.js'),
]).catch((error) => {
  const notice = document.getElementById('notice');
  notice.textContent = 'Line Test could not load the run viewer. Restart the local server, then reload this page.';
  notice.hidden = false;
  document.getElementById('connection').textContent = 'Dashboard unavailable';
  document.getElementById('run-title').textContent = 'Saved runs unavailable';
  document.getElementById('task-count').textContent = 'Catalog unavailable';
  document.getElementById('run-count').textContent = 'Local history unavailable';
  document.getElementById('refresh').addEventListener('click', () => window.location.reload());
  throw error;
});
const {
  $, drawEventRaster, drawPlot, el, eventTitle, evidence, incidentName, label, modeName, number, renderGrade,
  renderMetrics, renderProvenance, renderSignal, renderTraceSummary, runLabel, show, text, traceKinds,
} = inspection;

const state = {
  tasks: [], runs: [], seeds: [], taskId: null, limits: {}, token: '', operator: false, busy: false, historyError: null,
  archive: null, source: null, runId: null, run: null, events: [], controller: null,
  phase: 'baseline', node: 'gateway', replayCursor: null, replayTimer: null, refreshId: 0,
  selection: { kind: 'component', id: 'controller' }, sources: {}, depth: 'system', pinned: null,
};
const activeStates = new Set(['QUEUED', 'ACTIVE', 'STARTING', 'READY', 'RUNNING', 'VERIFYING']);
const messages = {
  unauthorized: 'Enter your token under Operator access to view local runs.',
  read_only: 'This workspace is read-only.',
  run_quota: 'The run limit is reached. Try again after an active run finishes.',
  already_terminal: 'The run has already finished.',
  not_found: 'The run or artifact is unavailable.',
  stream_quota: 'The server is busy streaming other runs.',
  recordings_unavailable: 'Saved runs are missing or failed validation.',
};

function notice(message = '') {
  text('notice', message);
  show('notice', Boolean(message));
}

async function request(path, { method = 'GET', body, signal, token = state.token } = {}) {
  const headers = token ? { Authorization: 'Bearer ' + token } : {};
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(apiUrl(path), { method, headers, body: body ? JSON.stringify(body) : undefined, signal });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    const message = messages[data?.error?.code] ?? 'Request failed (' + response.status + ').';
    throw Object.assign(new Error(message), { status: response.status });
  }
  return response;
}

async function json(path, options) { return (await request(path, options)).json(); }
const runPath = (id) => '/v1/runs/' + encodeURIComponent(id);
const recordingPath = (id) => '/v1/recordings/' + encodeURIComponent(id);
const description = (id) => state.tasks.find((task) => task.id === id);
const recordingsFor = (id) => state.archive?.runs.filter((run) => run.task_id === id) ?? [];
const comparisonFor = () => state.source === 'archive' ?
  recordingsFor(state.run?.task_id).find(({ run_id }) => run_id !== state.runId) :
  state.runs.find((run) => run.run_id !== state.runId && compatibleControls(state.run, run));
const visibleEvents = () => state.events.slice(0, state.replayCursor ?? state.events.length);
const replayInProgress = () => state.replayCursor !== null && state.replayCursor < state.events.length;

function option(value, title) {
  const item = el('option', title);
  item.value = value;
  return item;
}

function replaceOptions(select, options) {
  const previous = select.value;
  select.replaceChildren(...options);
  if (options.some(({ value }) => value === previous)) select.value = previous;
}

function renderTasks() {
  const query = $('search').value.trim().toLowerCase();
  const difficulty = $('difficulty').value;
  const matching = state.tasks.filter((task) => (!difficulty || task.difficulty === difficulty) &&
    [task.id, incidentName(task.id), task.category, task.public_prompt].some((value) => value.toLowerCase().includes(query)));
  $('task-list').replaceChildren(...matching.map((task) => {
    const row = el('button', null, 'catalog-row');
    row.type = 'button';
    row.setAttribute('aria-pressed', String(task.id === state.taskId));
    row.append(el('span', task.id, 'mono dim'), el('strong', incidentName(task.id)), el('span', task.difficulty, 'difficulty'));
    row.addEventListener('click', () => {
      state.taskId = task.id;
      renderTasks();
      $('task-detail').focus();
    });
    return row;
  }));
  if (!matching.length) $('task-list').append(el('p', 'No incidents match these filters.', 'empty'));

  const task = description(state.taskId);
  show('task-detail', Boolean(task));
  show('operator', state.operator);
  show('read-only', !state.operator);
  show('run-form', Boolean(task && state.operator && state.token && state.seeds.length));
  $('start-run').disabled = state.busy;
  if (!task) return;
  const detail = $('task-detail');
  detail.replaceChildren(el('h3', incidentName(task.id)), el('p', task.public_prompt), el('p', task.public_success_summary),
    el('p', task.budget.max_tool_calls + ' tool calls · ' + task.budget.wall_seconds + ' s budget', 'mono dim'));
  const tools = el('details', null, 'allowed-tools');
  tools.append(el('summary', 'Allowed operations'), el('p', task.required_tools.join(' · '), 'mono'));
  detail.append(tools);
  const recording = recordingsFor(task.id).find(({ mode }) => mode === 'reference');
  if (recording) {
    const open = el('button', 'Open saved run', 'primary');
    open.type = 'button';
    open.addEventListener('click', () => void selectRecording(recording.run_id, true));
    detail.append(open);
  }
}

function renderRuns() {
  const filter = $('run-filter').value;
  const list = $('run-list');
  const rows = state.runs.filter((run) => !filter || (filter === 'pass' && run.strict_pass === true) ||
    (filter === 'fail' && run.strict_pass === false) || (filter === 'ungraded' && run.strict_pass == null));
  text('run-count', number(state.runs.length) + (state.runs.length === 1 ? ' recent attempt' : ' recent attempts'));
  if (state.historyError || !rows.length) {
    list.replaceChildren(el('p', state.historyError ?? (state.runs.length ? 'No local runs match this filter.' :
      'Live runs appear here. The viewer opens with a saved test.'), 'empty'));
    if (state.historyError) text('run-count', 'Local run history unavailable');
    return;
  }
  list.replaceChildren(...rows.map((run) => {
    const button = el('button', null, 'history-row');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(state.source === 'local' && run.run_id === state.runId));
    const left = el('span');
    const right = el('span');
    left.append(el('strong', run.task_id), el('small', modeName(run.mode) + ' · ' + run.run_id.slice(0, 8), 'mono dim'));
    right.append(el('strong', runLabel(run), run.strict_pass === true ? 'pass' : run.strict_pass === false ? 'fault' : 'dim'),
      el('small', Number.isFinite(run.reward) ? 'Score ' + number(run.reward) : 'Ungraded', 'mono dim'));
    button.append(left, right);
    button.addEventListener('click', () => void selectLocal(run.run_id, true));
    return button;
  }));
}

function renderArchive() {
  const summary = $('control-summary');
  if (!state.archive) {
    text('archive-date', 'Saved runs unavailable');
    summary.replaceChildren();
    return;
  }
  const { since, counts } = state.archive;
  if (since) text('archive-date', 'Recorded since ' + new Intl.DateTimeFormat('en', {
    dateStyle: 'medium', timeZone: 'UTC',
  }).format(new Date(since)));
  summary.replaceChildren(...['reference', 'negative_control'].map((mode) => {
    const row = el('div');
    const count = counts[mode];
    row.append(el('dt', modeName(mode)), el('dd', count.passes + ' / ' + count.graded + ' strict passes', 'mono'));
    return row;
  }));
}

async function refresh() {
  const id = ++state.refreshId;
  const [catalog, recent, archive, models, sources] = await Promise.allSettled([
    json('/v1/tasks'), json('/v1/runs'), json('/v1/recordings'), json('/v1/leaderboards'), json('/v1/execution-sources'),
  ]);
  if (id !== state.refreshId) return;
  const connected = catalog.status === 'fulfilled';
  $('connection').dataset.state = connected ? 'online' : 'offline';
  text('connection', connected ? 'API online' : 'API unavailable');
  if (connected) {
    state.tasks = catalog.value.tasks;
    state.seeds = catalog.value.development_seeds;
    state.operator = catalog.value.reference_enabled;
    state.limits = catalog.value.probe_limits;
    state.taskId ??= state.tasks[0]?.id;
    text('task-count', state.tasks.length + ' incident scenarios');
    const versions = [...new Set(state.tasks.map((task) => task.version))];
    text('version', versions.length === 1 ? versions[0] : '');
    const levels = [...new Set(state.tasks.map((task) => task.difficulty))];
    replaceOptions($('difficulty'), [option('', 'All difficulties'), ...levels.map((level) => option(level, level))]);
    replaceOptions($('seed'), state.seeds.map((seed) => option(seed, seed)));
    text('penalty-note', 'Failed turns count against completion and receive a ' + number(state.limits.missed_turn_ms) +
      ' ms modeled penalty. Timing only successful replies could hide calls that never received audio.');
  }
  state.archive = archive.status === 'fulfilled' ? archive.value : null;
  state.sources = sources.status === 'fulfilled' ? sources.value : {};
  if (state.run) renderEvidence();
  renderArchive();
  renderTasks();
  state.runs = recent.status === 'fulfilled' ? recent.value.runs : [];
  state.historyError = recent.status === 'rejected' ? recent.reason.message : null;
  renderRuns();
  text('model-note', models.status === 'fulfilled' && models.value.model_rows.length === 0 ?
    'No comparable model evaluations have been recorded.' : 'Model results unavailable.');
  if (!connected) notice('The dashboard API is unavailable. Refresh data to retry.');
  else if (!state.archive) notice(archive.reason.message);
  else notice();
  if (!state.runId) {
    const opening = recordingsFor(state.taskId).find(({ mode }) => mode === 'reference');
    if (opening) void selectRecording(opening.run_id);
    else if (state.runs.length) void selectLocal(state.runs[0].run_id);
    else text('run-title', 'No run available');
  }
}

function selectNode(id) {
  state.node = id;
  selectExecution({ kind: 'component', id });
}

function selectExecution(selection) {
  state.selection = selection;
  if (selection.kind === 'event' && state.run?.end_at) {
    const index = state.events.findIndex(({ event_id }) => event_id === selection.id);
    if (index >= 0) {
      stopReplay();
      state.replayCursor = index + 1;
      showReplayPosition();
      return;
    }
  }
  renderEvidence();
}

function checkpoint() {
  const model = buildExecution(visibleEvents());
  const config = new Map([...model.observations].map(([service, item]) => {
    const { revision, values } = item.event.payload.result;
    return [service, { revision, values }];
  }));
  for (const [service, item] of model.configurations) {
    const prior = model.observations.get(service);
    if (item.event.payload.after && (!prior || item.event.seq > prior.event.seq)) config.set(service, item.event.payload.after);
  }
  return Object.fromEntries(config);
}

function renderPin() {
  show('pinned-state', Boolean(state.pinned));
  show('clear-position', Boolean(state.pinned));
  if (!state.pinned) return;
  const recorded = checkpoint();
  const before = state.pinned.config;
  const shared = Object.keys(before).filter((key) => Object.hasOwn(recorded, key));
  const delta = shared.flatMap((key) => stateDelta(before[key], recorded[key]).map((change) => ({ service: key, ...change })));
  const unavailable = [...new Set([...Object.keys(before), ...Object.keys(recorded)])].filter((key) => !shared.includes(key));
  $('pinned-state').replaceChildren(el('p', 'Pinned event ' + state.pinned.position + ' → event ' + visibleEvents().length, 'mono'),
    ...delta.map(({ service, path, before: a, after: b }) => el('p', service + '.' + path + '  ' +
      JSON.stringify(a) + ' → ' + JSON.stringify(b), 'mono')),
    ...unavailable.map((service) => el('p', 'A configuration snapshot is missing at one position for ' + service + '.')),
    ...(!delta.length && !unavailable.length ? [el('p', shared.length ? 'Captured configuration is unchanged.' :
      'No comparable configuration snapshots at these positions.')] : []));
}

function renderEvidence() {
  if (!state.run) return;
  const replaying = replayInProgress();
  const data = evidence(visibleEvents(), state.run, replaying);
  const events = visibleEvents();
  const selection = state.selection.kind === 'event' && !events.some(({ event_id }) => event_id === state.selection.id) ?
    { kind: 'event', id: events.at(-1)?.event_id } : state.selection;
  renderExecution(events, selection, state.sources, state.depth, selectExecution);
  renderPin();
  for (const button of document.querySelectorAll('[data-phase]')) {
    button.setAttribute('aria-pressed', String(button.dataset.phase === state.phase));
  }
  renderSignal(data, state.phase, state.node, selectNode, state.run);
  renderGrade(data, state.run, replaying);
  renderProvenance(state.run, replaying);
  renderMetrics(data, state.limits, state.phase);
  renderTraceSummary(data);
}

function renderRun() {
  const run = state.run;
  if (!run) return;
  const task = description(run.task_id);
  const archived = state.source === 'archive';
  const active = !run.end_at && activeStates.has(run.status);
  text('run-origin', archived ? 'SAVED TEST' : active ? 'LIVE RUN' : 'LOCAL RUN');
  text('run-tag', [run.task_id, run.seed != null ? 'SEED ' + run.seed : ''].filter(Boolean).join(' · '));
  text('run-title', incidentName(run.task_id));
  text('run-prompt', task?.public_prompt ?? '');
  text('run-subtitle', [modeName(run.mode), run.end_at ? 'Recorded' : label(run.status), run.run_id,
    run.environment_version,
    Number.isFinite(run.duration_ms) ? number(run.duration_ms) + ' ms wall clock' : ''].filter(Boolean).join('  /  '));
  show('run-details', true);
  show('cancel-run', active && Boolean(state.token));
  show('download', Boolean(run.end_at));
  const pair = archived ? recordingsFor(run.task_id) : [];
  show('control-pair', pair.length > 0);
  for (const button of $('control-pair').querySelectorAll('button')) {
    button.disabled = !pair.some((recording) => recording.mode === button.dataset.mode);
    button.setAttribute('aria-pressed', String(run.mode === button.dataset.mode));
  }
  renderEvidence();
  renderEvents();
}

function renderEvents() {
  const showReplay = Boolean(state.run?.end_at && state.events.length);
  const position = state.replayCursor ?? state.events.length;
  show('replay', showReplay);
  show('comparison', Boolean(!replayInProgress() && state.run?.end_at && comparisonFor()));
  if (showReplay) {
    $('replay-cursor').max = state.events.length;
    $('replay-cursor').value = position;
    $('replay-play').textContent = state.replayTimer === null ? 'Replay' : 'Pause';
    $('replay-step').disabled = state.replayTimer !== null;
    $('replay-back').disabled = position === 0;
    $('replay-step').disabled = state.replayTimer !== null || position === state.events.length;
    const offset = state.events[position - 1]?.monotonic_offset_ms ?? 0;
    text('replay-position', '+' + number(offset) + ' ms · ' + position + ' / ' + state.events.length);
    for (const button of document.querySelectorAll('[data-jump]')) button.disabled = !jumpEvent(button.dataset.jump);
  }
  const list = $('timeline');
  const previous = new Set([...list.querySelectorAll('details[open]')].map((item) => item.dataset.seq));
  const activeRow = document.activeElement?.closest('#timeline details')?.dataset.seq;
  const group = traceKinds[$('event-kind').value];
  const events = visibleEvents();
  drawEventRaster(events, state.run?.duration_ms);
  const rows = events.filter(({ kind }) => !group || group.includes(kind));
  list.replaceChildren(...rows.map((item) => {
    const detail = el('details', null, 'event');
    detail.dataset.seq = item.seq;
    detail.dataset.kind = item.kind;
    detail.open = previous.has(String(item.seq));
    const entry = el('summary');
    entry.append(el('span', '+' + number(item.monotonic_offset_ms) + ' ms', 'mono dim'),
      el('strong', eventTitle(item)));
    detail.append(entry, el('pre', JSON.stringify(item.payload, null, 2)));
    if (state.selection.kind === 'event' && state.selection.id === item.event_id) detail.dataset.selected = 'true';
    entry.addEventListener('click', (event) => {
      event.preventDefault();
      detail.open = !detail.open;
      selectExecution({ kind: 'event', id: item.event_id });
    });
    return detail;
  }));
  if (!rows.length) list.append(el('p', state.replayCursor === 0 ? 'Replay is at the start of the trace.' :
    state.events.length ? 'No events in this view.' : 'Waiting for run events.', 'empty'));
  if (activeRow) [...list.querySelectorAll('details')].find((row) => row.dataset.seq === activeRow)
    ?.firstElementChild.focus({ preventScroll: true });
}

function openRun(id, source) {
  state.controller?.abort();
  stopReplay();
  const controller = new AbortController();
  state.controller = controller;
  Object.assign(state, { source, runId: id, run: null, events: [], phase: 'baseline', node: 'gateway', replayCursor: null });
  state.selection = { kind: 'component', id: 'controller' };
  state.pinned = null;
  $('comparison').open = false;
  $('comparison-content').replaceChildren();
  $('event-kind').value = '';
  $('provenance').open = false;
  show('run-details', false);
  show('retry-trace', false);
  show('download', false);
  show('cancel-run', false);
  if (source === 'local') {
    show('control-pair', false);
    text('run-origin', 'LOCAL RUN');
    text('run-tag', 'LOADING');
    text('run-title', 'Loading local run');
    text('run-prompt', '');
  }
  text('run-subtitle', 'Loading trace…');
  notice();
  return controller;
}

async function selectRecording(id, focus = false) {
  const { signal } = openRun(id, 'archive');
  try {
    const { manifest, events } = await json(recordingPath(id), { signal });
    if (signal.aborted) return;
    state.run = manifest;
    state.events = events;
    state.phase = events.findLast(({ kind }) => kind === 'metric_sample')?.payload.window ?? 'baseline';
    const stages = evidence(events, manifest, false).stage;
    state.node = ['stt', 'llm', 'tts'].find((node) => stages[node]?.errors > 0) ?? 'gateway';
    renderRun();
    renderRuns();
    if (focus) $('run-title').focus();
  } catch (error) {
    if (!signal.aborted) {
      text('run-subtitle', 'Recorded trace unavailable');
      notice(error.message);
    }
  }
}

async function selectLocal(id, focus = false) {
  const { signal } = openRun(id, 'local');
  const path = runPath(id);
  try {
    const initial = await json(path, { signal });
    if (signal.aborted) return;
    state.run = initial;
    renderRun();
    if (focus) $('run-title').focus();
    const terminal = await followRun(path, signal);
    if (signal.aborted) return;
    state.run = terminal;
    state.phase = state.events.findLast(({ kind }) => kind === 'metric_sample')?.payload.window ?? 'baseline';
    renderRun();
    void refresh();
  } catch (error) {
    if (!signal.aborted) {
      show('retry-trace', true);
      text('run-subtitle', 'Local trace unavailable');
      notice(error.message);
    }
  }
}

async function followRun(path, signal) {
  let cursor = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await request(path + '/events?after_seq=' + cursor, { signal });
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done || signal.aborted) break;
          buffer += value;
          const frames = buffer.split('\n\n');
          buffer = frames.pop();
          let changed = false;
          for (const frame of frames) {
            if (frame.startsWith('event: unavailable')) throw new Error('The trace stream is unavailable.');
            const line = frame.split('\n').find((entry) => entry.startsWith('data: '));
            if (!line) continue;
            const event = JSON.parse(line.slice(6));
            if (event.seq <= cursor) continue;
            cursor = event.seq;
            state.events.push(event);
            if (!state.run.end_at && event.kind === 'state_changed' && activeStates.has(event.payload.to)) {
              state.run.status = event.payload.to;
            }
            changed = true;
          }
          if (changed) renderRun();
        }
      } finally { await reader.cancel(); }
      if (signal.aborted) return;
      const snapshot = await json(path, { signal });
      if (snapshot.end_at) return snapshot;
      throw new Error('The run is still active and the stream closed.');
    } catch (error) {
      if (signal.aborted) return;
      if (attempt >= 2 || [401, 403, 404].includes(error.status)) throw error;
      text('run-subtitle', 'Reconnecting after event ' + cursor + '…');
      await new Promise((resolve) => setTimeout(resolve, 400));
      if (signal.aborted) return;
    }
  }
}

function stopReplay() {
  clearTimeout(state.replayTimer);
  state.replayTimer = null;
}

function showReplayPosition() {
  const lastSample = visibleEvents().findLast(({ kind }) => kind === 'metric_sample');
  state.phase = lastSample?.payload.window ?? 'baseline';
  renderEvidence();
  renderEvents();
}

function queueReplay(startTime, startOffset) {
  const next = state.events[state.replayCursor];
  if (!next) {
    stopReplay();
    showReplayPosition();
    return;
  }
  const speed = Number($('replay-speed').value);
  const delay = Math.max(0, (next.monotonic_offset_ms - startOffset) / speed - (performance.now() - startTime));
  state.replayTimer = setTimeout(() => {
    state.replayCursor++;
    state.selection = { kind: 'event', id: next.event_id };
    queueReplay(startTime, startOffset);
  }, delay);
  showReplayPosition();
}

$('replay-play').addEventListener('click', () => {
  if (state.replayTimer !== null) {
    stopReplay();
    renderEvents();
    return;
  }
  if (state.replayCursor === null || state.replayCursor === state.events.length) state.replayCursor = 0;
  const previous = state.events[state.replayCursor - 1]?.monotonic_offset_ms ?? 0;
  queueReplay(performance.now(), previous);
});
$('replay-step').addEventListener('click', () => {
  const position = state.replayCursor ?? state.events.length;
  seek(Math.min(position + 1, state.events.length));
});
$('replay-back').addEventListener('click', () => seek(Math.max(0, (state.replayCursor ?? state.events.length) - 1)));
$('replay-cursor').addEventListener('input', (event) => {
  seek(Number(event.target.value));
});
$('replay-speed').addEventListener('change', () => {
  if (state.replayTimer === null) return;
  stopReplay();
  queueReplay(performance.now(), state.events[state.replayCursor - 1]?.monotonic_offset_ms ?? 0);
});

function seek(position) {
  stopReplay();
  state.replayCursor = position;
  state.selection = { kind: 'event', id: state.events[position - 1]?.event_id };
  showReplayPosition();
}

function jumpEvent(name) {
  if (name === 'repair') return state.events.find(({ kind }) => kind === 'config_changed');
  if (name === 'verification') return state.events.find(({ kind }) => kind === 'verification_started');
  return state.events.find(({ kind, payload }) => kind === 'execution' && payload.window === 'baseline' &&
    ['unavailable', 'timeout', 'failed'].includes(payload.status)) ??
    state.events.find(({ kind, payload }) => kind === 'metric_sample' && payload.window === 'baseline' && payload.failed > 0);
}

for (const button of document.querySelectorAll('[data-jump]')) button.addEventListener('click', () => {
  const event = jumpEvent(button.dataset.jump);
  if (event) selectExecution({ kind: 'event', id: event.event_id });
});
for (const button of document.querySelectorAll('[data-depth]')) button.addEventListener('click', () => {
  state.depth = button.dataset.depth;
  for (const peer of document.querySelectorAll('[data-depth]')) peer.setAttribute('aria-pressed', String(peer === button));
  renderEvidence();
});
$('pin-position').addEventListener('click', () => {
  state.pinned = { position: visibleEvents().length, config: checkpoint() };
  renderPin();
});
$('clear-position').addEventListener('click', () => {
  state.pinned = null;
  renderPin();
});
$('comparison').addEventListener('toggle', async () => {
  if (!$('comparison').open || !state.run) return;
  const id = state.runId;
  const current = { manifest: state.run, events: state.events };
  const alternate = comparisonFor();
  if (!alternate) return;
  try {
    const options = { signal: state.controller.signal };
    let pair;
    if (state.source === 'archive') pair = await json(recordingPath(alternate.run_id), options);
    else {
      const trajectory = await request(runPath(alternate.run_id) + '/artifacts/trajectory.jsonl', options);
      pair = { manifest: alternate, events: (await trajectory.text()).trimEnd().split('\n').map((line) => JSON.parse(line)) };
    }
    if (state.runId !== id) return;
    if (!compatibleControls(current.manifest, pair.manifest)) throw new Error('The recordings use different task instances or versions.');
    renderComparison(current, pair);
  } catch (error) {
    if (state.runId === id && !state.controller.signal.aborted) text('comparison-content', error.message);
  }
});

for (const button of document.querySelectorAll('[data-phase]')) {
  button.addEventListener('click', () => {
    const sample = state.events.find(({ kind, payload }) => kind === 'metric_sample' && payload.window === button.dataset.phase);
    if (sample && state.run?.end_at) {
      selectExecution({ kind: 'event', id: sample.event_id });
      return;
    }
    state.phase = button.dataset.phase;
    renderEvidence();
  });
}
for (const button of document.querySelectorAll('[data-mode]')) {
  button.addEventListener('click', () => {
    if (state.source !== 'archive' || state.run?.mode === button.dataset.mode) return;
    const entry = recordingsFor(state.run.task_id).find((item) => item.mode === button.dataset.mode);
    if (entry) void selectRecording(entry.run_id);
  });
}
for (const anchor of document.querySelectorAll('.rail-nav a')) {
  anchor.addEventListener('click', () => {
    document.querySelector('.rail-nav [aria-current]')?.removeAttribute('aria-current');
    anchor.setAttribute('aria-current', 'location');
  });
}
replaceOptions($('event-kind'), [option('', 'All events'), option('tools', 'Tool activity'),
  option('execution', 'Execution spans'), option('probes', 'Probe samples'), option('lifecycle', 'Run lifecycle')]);
$('event-kind').addEventListener('change', renderEvents);
$('search').addEventListener('input', renderTasks);
$('difficulty').addEventListener('change', renderTasks);
$('run-filter').addEventListener('change', () => state.runs.length && renderRuns());
$('refresh').addEventListener('click', () => void refresh());
$('retry-trace').addEventListener('click', () => void selectLocal(state.runId));
$('operator-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const token = $('token').value.trim();
  $('token').value = '';
  try {
    await json('/v1/runs', { token });
    state.token = token;
    $('operator').open = false;
    $('operator').querySelector('summary').textContent = 'Operator connected';
    await refresh();
  } catch { notice('Could not connect with that operator token.'); }
});
$('run-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!state.taskId || state.busy) return;
  state.busy = true;
  $('start-run').disabled = true;
  try {
    const run = await json('/v1/runs', { method: 'POST',
      body: { task_id: state.taskId, seed: Number($('seed').value), mode: $('mode').value } });
    void selectLocal(run.run_id, true);
  } catch (error) { notice(error.message); }
  finally {
    state.busy = false;
    $('start-run').disabled = false;
  }
});
$('cancel-run').addEventListener('click', async () => {
  const id = state.runId;
  $('cancel-run').disabled = true;
  try {
    await json(runPath(id) + '/cancel', { method: 'POST' });
    if (state.runId === id && !state.run?.end_at) text('run-subtitle', 'Cancellation requested…');
  } catch (error) { notice(error.message); }
  finally { $('cancel-run').disabled = false; }
});
$('download').addEventListener('click', async () => {
  const id = state.runId;
  try {
    const blob = state.source === 'archive' ?
      new Blob([state.events.map((event) => JSON.stringify(event)).join('\n') + '\n'], { type: 'application/x-ndjson' }) :
      await (await request(runPath(id) + '/artifacts/trajectory.jsonl')).blob();
    const url = URL.createObjectURL(blob);
    const link = el('a');
    link.href = url;
    link.download = id + '.jsonl';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) { notice(error.message); }
});
const chartResize = new ResizeObserver(() => {
  if (state.run && !$('plot').hidden) {
    const data = evidence(visibleEvents(), state.run, replayInProgress());
    drawPlot(data.samples, state.limits, state.phase);
  }
  if (state.run && !$('event-raster').hidden) drawEventRaster(visibleEvents(), state.run.duration_ms);
});
chartResize.observe($('plot'));
chartResize.observe($('event-raster'));
void refresh();

