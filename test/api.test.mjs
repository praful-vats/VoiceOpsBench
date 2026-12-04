import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { api } from '../src/api.mjs';
import { buildExecution, relatedEntries, sourceMatch, stateDelta } from '../frontend/execution-model.js';

async function open(context, token = null) {
  const app = api({ root: mkdtempSync(join(tmpdir(), 'voiceopsbench-api-')), token, publicOrigin: '' });
  await once(app.server.listen(0, '127.0.0.1'), 'listening');
  context.after(async () => {
    await app.drain();
    app.server.closeAllConnections();
    await new Promise((resolve) => app.server.close(resolve));
  });
  const url = 'http://127.0.0.1:' + app.server.address().port;
  return (path, options) => fetch(url + path, options);
}

const payload = { task_id: 'VOICE-001', seed: 11, mode: 'reference' };

test('root serves the dashboard and its assets with operator authentication enabled', async (context) => {
  const request = await open(context, 'fixed-synthetic-test-token-1234567890');
  const page = await request('/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /^text\/html/);
  assert.match(await page.text(), /<title>Line Test<\/title>/);
  assert.match((await request('/assets/dashboard.css')).headers.get('content-type'), /^text\/css/);
  assert.match((await request('/assets/dashboard.js')).headers.get('content-type'), /^text\/javascript/);
  assert.match((await request('/assets/inspection.js')).headers.get('content-type'), /^text\/javascript/);
  assert.equal((await request('/v1/runs')).status, 401);
  assert.equal((await request('/assets/other.js')).status, 401);
});

test('read-only API serves metadata and rejects mutation by default', async (context) => {
  const request = await open(context);
  const health = await request('/healthz');
  assert.equal(health.status, 200);
  const sameOrigin = { Origin: new URL(health.url).origin };
  assert.equal((await request('/v1/tasks', { headers: sameOrigin })).status, 200);
  const catalog = await (await request('/v1/tasks')).json();
  assert.equal(catalog.reference_enabled, false);
  assert.equal(catalog.tasks.length, 20);
  assert.equal((await request('/v1/runs', { method: 'POST' })).status, 403);
  assert.deepEqual((await (await request('/v1/leaderboards')).json()).model_rows, []);
});

test('recordings expose verified public controls without granting local run access', async (context) => {
  const request = await open(context, 'fixed-synthetic-test-token-1234567890');
  const archive = await (await request('/v1/recordings')).json();
  assert.equal(archive.runs.length, 40);
  assert.ok(archive.counts.reference.graded > 0 && archive.counts.negative_control.graded > 0);
  assert.ok(archive.runs.every(({ mode, seed }) => ['reference', 'negative_control'].includes(mode) && seed === 11));
  const pair = archive.runs.filter(({ task_id }) => task_id === 'VOICE-001');
  const recordings = await Promise.all(pair.map(async ({ run_id }) => {
    const response = await request('/v1/recordings/' + run_id);
    assert.equal(response.status, 200);
    const { manifest, events } = await response.json();
    const raw = events.map((event) => JSON.stringify(event)).join('\n') + '\n';
    assert.equal(createHash('sha256').update(raw).digest('hex'), manifest.artifact_sha256['trajectory.jsonl']);
    assert.equal(events.at(-1).kind, 'run_completed');
    assert.deepEqual(Object.keys(manifest.artifact_sha256), ['trajectory.jsonl']);
    assert.equal((await request('/v1/runs/' + run_id)).status, 401);
    return manifest;
  }));
  assert.equal(recordings[0].instance_sha256, recordings[1].instance_sha256);
  assert.equal(recordings[0].environment_sha256, recordings[1].environment_sha256);
  assert.equal(recordings.find(({ mode }) => mode === 'reference').strict_pass, true);
  assert.equal(recordings.find(({ mode }) => mode === 'negative_control').strict_pass, false);
  assert.equal((await request('/v1/recordings/unavailable')).status, 404);
  assert.equal((await request('/v1/recordings/' + pair[0].run_id, { method: 'POST' })).status, 401);
});

test('operator run has replayable authenticated SSE and verified grade', async (context) => {
  const token = 'fixed-synthetic-test-token-1234567890';
  const request = await open(context, token);
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  assert.equal((await request('/v1/runs', { method: 'POST' })).status, 401);
  const response = await request('/v1/runs', { method: 'POST', headers, body: JSON.stringify(payload) });
  assert.equal(response.status, 202);
  const { run_id } = await response.json();
  const url = '/v1/runs/' + run_id;
  const current = await (await request(url, { headers })).json();
  assert.equal(current.reward, null);
  assert.equal((await request(url + '/events')).status, 401);
  const timeline = await (await request(url + '/events', { headers })).text();
  const events = timeline.split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)));
  assert.ok(events.length > 5);
  assert.deepEqual(events.map((entry) => entry.seq), events.map((_, index) => index + 1));
  assert.equal(events.at(-1).kind, 'run_completed');
  assert.equal(events.at(-1).payload.reward, 1);
  const model = buildExecution(events);
  const attempted = relatedEntries(model, { kind: 'source', id: 'provider' });
  assert.ok(attempted.some(({ event }) => event.payload.window === 'baseline' &&
    event.payload.component === 'tts' && event.payload.status === 'unavailable'));
  assert.ok(attempted.some(({ event }) => event.payload.window === 'verification' &&
    event.payload.component === 'tts' && event.payload.status === 'complete'));
  const mutation = model.configurations.get('tts');
  assert.equal(mutation.event.payload.after.revision, mutation.event.payload.before.revision + 1);
  assert.ok(stateDelta(mutation.event.payload.before, mutation.event.payload.after).some(({ path }) => path.startsWith('values.weights.')));
  assert.ok(mutation.links.some(([, relation]) => relation === 'Tool invocation that wrote this revision'));
  assert.equal(model.grade.event.payload.output.reward, 1);
  assert.equal(model.grade.links.filter(([, relation]) => relation === 'Recorded grader input').length, 2);
  const sources = await (await request('/v1/execution-sources')).json();
  assert.match(sources.provider.code, /^function providerStage/);
  assert.match(sourceMatch(attempted[0], sources.provider), /source revision matches/);
  assert.equal((await request('/v1/execution-sources/../../src/controller.mjs', { headers })).status, 404);
  assert.equal(buildExecution(events.slice(0, mutation.event.seq - 1)).configurations.has('tts'), false);
  const resume = await (await request(url + '/events', { headers: { ...headers, 'last-event-id': String(events.length - 1) } })).text();
  assert.equal(resume.match(/^id:/gm).length, 1);
  const result = await (await request(url, { headers })).json();
  assert.equal(result.strict_pass, true);
  assert.deepEqual(Object.keys(result.artifact_sha256), ['trajectory.jsonl']);
  assert.equal((await request(url + '/artifacts/operator/probes.json', { headers })).status, 404);
  assert.equal((await request(url + '/artifacts/trajectory.jsonl', { headers })).status, 200);
});

test('operator cancellation is recorded as a null grade', async (context) => {
  const token = 'fixed-synthetic-test-token-1234567890';
  const request = await open(context, token);
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  const started = await (await request('/v1/runs', { method: 'POST', headers, body: JSON.stringify(payload) })).json();
  const path = '/v1/runs/' + started.run_id;
  assert.equal((await request(path + '/cancel', { method: 'POST', headers })).status, 202);
  await (await request(path + '/events', { headers })).text();
  const result = await (await request(path, { headers })).json();
  assert.equal(result.status, 'CANCELED');
  assert.equal(result.reward, null);
});

