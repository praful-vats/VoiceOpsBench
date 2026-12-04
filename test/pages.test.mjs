import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { apiUrl, voiceSocketUrl } from '../frontend/config.js';

test('local and Pages builds resolve API, WebSocket and static assets', async (context) => {
  const dir = await mkdtemp(join(tmpdir(), 'line-test-pages-'));
  context.after(() => rm(dir, { recursive: true, force: true }));
  const config = fileURLToPath(new URL('../scripts/build-pages.mjs', import.meta.url));
  execFileSync(process.execPath, [config], {
    cwd: dir, env: { ...process.env, LINE_TEST_BACKEND_ORIGIN: 'https://api.example/' },
  });
  const dist = join(dir, 'dist');
  globalThis.location = new URL('http://localhost:8787/live');
  context.after(() => { delete globalThis.location; });
  assert.equal(apiUrl('/v1/tasks').href, 'http://localhost:8787/v1/tasks');
  assert.equal(voiceSocketUrl().href, 'ws://localhost:8787/live/ws');

  globalThis.location = new URL('https://owner.github.io/VoiceOpsBench/');
  const pages = await import(pathToFileURL(join(dist, 'assets', 'config.js')));
  assert.equal(pages.apiUrl('/v1/tasks').href, 'https://api.example/v1/tasks');
  assert.equal(pages.apiUrl('/live/health').href, 'https://api.example/live/health');
  assert.equal(pages.voiceSocketUrl().href, 'wss://api.example/live/ws');
  assert.equal(pages.healthTimeoutMs, 15_000);
  assert.equal(pages.callConnectTimeoutMs, 30_000);
  for (const name of ['index.html', 'live.html', 'benchmarks.html']) {
    const page = new URL(name, location);
    const html = await readFile(join(dist, name), 'utf8');
    assert.match(html, /rel="icon"[^>]*href="data:image\/png;base64,/);
    const references = [...html.matchAll(/(?:href|src)="([^"#][^"]*)"/g)]
      .filter(([, reference]) => !reference.startsWith('data:'));
    assert.ok(references.length);
    for (const [, reference] of references) {
      const path = new URL(reference, page).pathname;
      assert.ok(path.startsWith('/VoiceOpsBench/'));
      await readFile(join(dist, path.slice('/VoiceOpsBench/'.length)));
    }
  }
  await readFile(join(dist, 'assets', 'voice-worklet.js'));
});
