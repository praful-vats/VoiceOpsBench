import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, statSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { check, choice, DEADLINE_MS, integer, MAX_SEED, record, SLO_MS } from './contracts.mjs';
import { runIncident } from './controller.mjs';
import { publicManifest } from './artifacts.mjs';
import { TASKS, DEV_SEEDS } from './tasks.mjs';
import { loadRecordings } from './recordings.mjs';
import { executionSources } from './execution.mjs';
import { liveProxy } from './live-proxy.mjs';

const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const MAX_BODY = 2048;
const MAX_TRACE = 1_048_576;
const DASHBOARD = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/benchmarks', ['index.html', 'text/html; charset=utf-8']],
  ['/benchmarks.html', ['index.html', 'text/html; charset=utf-8']],
  ['/assets/dashboard.css', ['dashboard.css', 'text/css; charset=utf-8']],
  ['/assets/dashboard.js', ['dashboard.js', 'text/javascript; charset=utf-8']],
  ['/assets/inspection.js', ['inspection.js', 'text/javascript; charset=utf-8']],
  ['/assets/execution-model.js', ['execution-model.js', 'text/javascript; charset=utf-8']],
  ['/assets/execution-view.js', ['execution-view.js', 'text/javascript; charset=utf-8']],
  ['/assets/execution.css', ['execution.css', 'text/css; charset=utf-8']],
  ['/live', ['live.html', 'text/html; charset=utf-8']],
  ['/live.html', ['live.html', 'text/html; charset=utf-8']],
  ['/assets/config.js', ['config.js', 'text/javascript; charset=utf-8']],
  ['/assets/deployment.js', ['deployment.js', 'text/javascript; charset=utf-8']],
  ['/assets/live.css', ['live.css', 'text/css; charset=utf-8']],
  ['/assets/live.js', ['live.js', 'text/javascript; charset=utf-8']],
  ['/assets/voice-worklet.js', ['voice-worklet.js', 'text/javascript; charset=utf-8']],
  ['/assets/live-cases.js', ['live-cases.js', 'text/javascript; charset=utf-8']],
]);

function send(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(JSON.stringify(value));
}

function failure(response, status, code) { send(response, status, { error: { code } }); }
async function body(request) {
  check(request.headers['content-type']?.split(';')[0] === 'application/json',
    'invalid_argument', 'Expected application/json.');
  check(request.headers['content-length'] === undefined || Number(request.headers['content-length']) <= MAX_BODY,
    'payload_too_large', 'Request exceeds the byte limit.');
  let bytes = 0;
  const parts = [];
  for await (const part of request) {
    bytes += part.length;
    check(bytes <= MAX_BODY, 'payload_too_large', 'Request exceeds the byte limit.');
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

function matches(header, token) {
  if (!token || typeof header !== 'string') return false;
  const actual = Buffer.from(header);
  const expected = Buffer.from('Bearer ' + token);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function api({ root, token = null, concurrency = 2, voiceUrl = null, publicOrigin = null, siteOrigin = null }) {
  if (token !== null) {
    check(typeof token === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(token), 'invalid_argument', 'Invalid operator token.');
  }
  integer(concurrency, 1, 2, 'concurrency');
  const voiceTarget = voiceUrl && new URL(voiceUrl);
  if (voiceTarget && (voiceTarget.protocol !== 'http:' || voiceTarget.username || voiceTarget.password)) {
    throw new Error('Expected a private HTTP voice worker URL.');
  }
  for (const origin of [siteOrigin, publicOrigin]) {
    if (origin && (new URL(origin).origin !== origin || !origin.startsWith('https://'))) {
      throw new Error('Expected a canonical HTTPS origin.');
    }
  }
  const websocketSources = siteOrigin ? siteOrigin.replace('https:', 'wss:') :
    'ws://localhost:* ws://127.0.0.1:*' + (publicOrigin ? ' ' + publicOrigin.replace('https:', 'wss:') : '');
  function originAllowed(request, required = false) {
    const origin = request.headers.origin;
    if (!origin) return !required;
    return origin === (siteOrigin ?? 'http://' + request.headers.host) || origin === publicOrigin;
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  // Keep the dashboard matched to this process's API if files change on disk.
  const dashboard = new Map([...DASHBOARD].map(([path, [file, contentType]]) =>
    [path, { contentType, contents: readFileSync(new URL('../frontend/' + file, import.meta.url)) }]));
  const running = new Map();
  const archive = loadRecordings();
  const instrumented = loadRecordings(new URL('../results/execution-controls/', import.meta.url));
  if (archive && instrumented) {
    const byCase = new Map([...instrumented.recordings.values()].map(({ manifest }) =>
      [manifest.task_id + '/' + manifest.mode, manifest.run_id]));
    archive.recordings = new Map([...archive.recordings].map(([id, row]) => {
      const replacement = byCase.get(row.manifest.task_id + '/' + row.manifest.mode);
      return replacement ? [replacement, instrumented.recordings.get(replacement)] : [id, row];
    }));
  }
  const streamLimit = 10;
  let streams = 0;
  let draining = false;

  function manifest(id) {
    const path = join(root, id, 'manifest.json');
    return existsSync(path) ? publicManifest(JSON.parse(readFileSync(path, 'utf8'))) : null;
  }

  function trajectory(id) {
    const path = join(root, id, 'trajectory.jsonl');
    if (!existsSync(path)) return '';
    check(statSync(path).size <= MAX_TRACE, 'artifact_limit', 'Trace exceeds API limit.');
    return readFileSync(path, 'utf8');
  }

  function stream(request, response, id, url) {
    const rawCursor = request.headers['last-event-id'] ?? url.searchParams.get('after_seq') ?? '0';
    check(typeof rawCursor === 'string' && /^\d{1,6}$/.test(rawCursor), 'invalid_argument', 'Invalid event cursor.');
    let cursor = Number(rawCursor);
    if (streams >= streamLimit) return failure(response, 429, 'stream_quota');
    streams++;
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    response.flushHeaders();
    let lastWrite = Date.now();
    const closeAt = lastWrite + 180_000;
    const interval = setInterval(pump, 100);
    response.once('close', () => { clearInterval(interval); streams--; });
    pump();

    function pump() {
      if (response.writableEnded) return;
      try {
        const contents = trajectory(id);
        const lines = contents.split('\n');
        lines.pop(); // A write concurrent with this read may end with a partial line.
        for (const line of lines) {
          const event = JSON.parse(line);
          if (event.seq <= cursor) continue;
          response.write('id: ' + event.seq + '\nevent: trace\ndata: ' + line + '\n\n');
          cursor = event.seq;
          lastWrite = Date.now();
          if (response.writableLength > MAX_TRACE) return response.end();
        }
        if (!running.has(id) || Date.now() >= closeAt || draining) return response.end();
        if (Date.now() - lastWrite >= 10_000) {
          response.write(': heartbeat\n\n');
          lastWrite = Date.now();
        }
      } catch {
        response.write('event: unavailable\ndata: {"error":"trace_unavailable"}\n\n');
        response.end();
      }
    }
  }

  async function route(request, response) {
    const url = new URL(request.url, 'http://127.0.0.1');
    const path = url.pathname;
    const method = request.method;
    if (!originAllowed(request)) {
      return failure(response, 403, 'origin_denied');
    }
    if (method === 'GET' && dashboard.has(path)) {
      const { contentType, contents } = dashboard.get(path);
      response.writeHead(200, {
        'Content-Type': contentType,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'self'; connect-src 'self'" +
          (path === '/live' || path === '/live.html' ? ' ' + websocketSources : '') +
          "; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      });
      return response.end(contents);
    }
    if (method === 'GET' && path === '/healthz') return send(response, 200, { status: 'ok' });
    if (method === 'GET' && path === '/live/health') {
      let ready = false;
      if (voiceTarget && !draining) {
        try {
          const result = await fetch(new URL('/live/health', voiceTarget), { signal: AbortSignal.timeout(1500) });
          ready = result.ok && (await result.json()).ready === true;
        } catch {}
      }
      return send(response, ready ? 200 : 503, { ready });
    }
    if (method === 'GET' && path === '/v1/execution-sources') return send(response, 200, executionSources);
    if (method === 'GET' && path === '/v1/tasks') {
      return send(response, 200, { tasks: TASKS, development_seeds: DEV_SEEDS,
        reference_enabled: token !== null, models_enabled: false,
        probe_limits: { first_audio_ms: SLO_MS, missed_turn_ms: DEADLINE_MS } });
    }
    if (method === 'GET' && path === '/v1/leaderboards') {
      return send(response, 200, { status: 'no_model_evaluations', model_rows: [] });
    }
    if (method === 'GET' && path === '/v1/recordings') {
      if (!archive) return failure(response, 503, 'recordings_unavailable');
      const runs = [...archive.recordings.values()].map(({ manifest }) => ({
        run_id: manifest.run_id, task_id: manifest.task_id, mode: manifest.mode, seed: manifest.seed,
      }));
      return send(response, 200, { counts: archive.counts, since: archive.since, runs });
    }
    const recordingRoute = /^\/v1\/recordings\/([a-z0-9-]+)$/.exec(path);
    if (method === 'GET' && recordingRoute) {
      const row = archive?.recordings.get(recordingRoute[1]);
      return row ? send(response, 200, row) : failure(response, 404, 'not_found');
    }
    if (token !== null && !matches(request.headers.authorization, token)) return failure(response, 401, 'unauthorized');
    if (method === 'POST' && token === null) return failure(response, 403, 'read_only');
    if (path === '/v1/runs' && method === 'POST') {
      if (draining || running.size >= concurrency) return failure(response, 429, 'run_quota');
      const data = record(await body(request), ['task_id', 'seed', 'mode']);
      choice(data.task_id, TASKS.map(({ id }) => id), 'task');
      integer(data.seed, 0, MAX_SEED, 'seed');
      choice(data.mode, ['reference', 'negative_control'], 'mode');
      if (draining || running.size >= concurrency) return failure(response, 429, 'run_quota');
      const id = randomUUID();
      const session = { task_id: data.task_id, seed: data.seed, mode: data.mode, cancellation: new AbortController() };
      running.set(id, session);
      session.job = runIncident({ taskId: data.task_id, seed: data.seed, mode: data.mode,
        runId: id, root, signal: session.cancellation.signal }).catch(() => {
        console.error('Run artifact finalization failed for ' + id);
      }).finally(() => running.delete(id));
      return send(response, 202, { run_id: id, status: 'QUEUED' });
    }
    if (method === 'GET' && path === '/v1/runs') {
      const rows = readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && ID.test(entry.name))
        .map((entry) => manifest(entry.name)).filter(Boolean)
        .sort((a, b) => b.end_at.localeCompare(a.end_at)).slice(0, 50);
      return send(response, 200, { runs: rows });
    }
    const route = /^\/v1\/runs\/([^/]+)(?:\/(events|cancel|artifacts\/trajectory\.jsonl))?$/.exec(path);
    if (!route || !ID.test(route[1])) return failure(response, 404, 'not_found');
    const [, id, operation] = route;
    const current = running.get(id);
    const recorded = manifest(id);
    if (!current && !recorded) return failure(response, 404, 'not_found');
    if (operation === 'events' && method === 'GET') return stream(request, response, id, url);
    if (!operation && method === 'GET') {
      return send(response, 200, recorded ?? { run_id: id, task_id: current.task_id, mode: current.mode,
        seed: current.seed, status: 'ACTIVE', grade: null, reward: null });
    }
    if (operation === 'cancel' && method === 'POST') {
      if (!current) return failure(response, 409, 'already_terminal');
      current.cancellation.abort(new Error('Operator canceled from the API.'));
      return send(response, 202, { run_id: id, status: 'CANCELING' });
    }
    if (operation === 'artifacts/trajectory.jsonl' && method === 'GET') {
      if (!recorded) return failure(response, 409, 'artifact_pending');
      response.writeHead(200, { 'Content-Type': 'application/x-ndjson',
        'Content-Disposition': 'attachment; filename="trajectory.jsonl"', 'X-Content-Type-Options': 'nosniff' });
      return response.end(trajectory(id));
    }
    return failure(response, 405, 'method_not_allowed');
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000 }, (request, response) => {
    route(request, response).catch((error) => {
      if (response.headersSent) return response.end();
      if (error.code === 'payload_too_large') return failure(response, 413, error.code);
      if (error instanceof SyntaxError || error.code === 'invalid_argument') return failure(response, 400, 'invalid_argument');
      return failure(response, 500, 'api_error');
    });
  });
  const disconnectCalls = liveProxy(server, voiceTarget, (request, required) => !draining && originAllowed(request, required));
  return {
    server,
    async drain() {
      draining = true;
      disconnectCalls();
      const active = [...running.values()];
      for (const session of active) session.cancellation.abort(new Error('Server shut down.'));
      await Promise.all(active.map(({ job }) => job));
    },
  };
}

export async function serve(root) {
  const site = process.env.LINE_TEST_SITE;
  const server = api({ root, token: process.env.VOICEOPSBENCH_OPERATOR_TOKEN ?? null,
    voiceUrl: process.env.LINE_TEST_VOICE_URL, publicOrigin: process.env.LINE_TEST_PUBLIC_ORIGIN,
    siteOrigin: site?.startsWith('https://') ? site : null });
  const port = integer(Number(process.env.VOICEOPSBENCH_PORT ?? 8787), 1024, 65535, 'HTTP port');
  const bind = choice(process.env.LINE_TEST_BIND ?? '127.0.0.1', ['127.0.0.1', '0.0.0.0'], 'bind address');
  await new Promise((ready, reject) => {
    server.server.once('error', reject);
    server.server.listen(port, bind, ready);
  });
  console.log('Line Test: http://127.0.0.1:' + port);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
    await server.drain();
    server.server.close();
  });
}
