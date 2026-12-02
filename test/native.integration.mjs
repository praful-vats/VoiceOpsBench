import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { runIncident } from '../src/controller.mjs';
import { nativeConfig, schemaName } from '../src/postgres.mjs';
import { liveSessions } from '../src/redis.mjs';

const windows = process.platform === 'win32';
const root = mkdtempSync(join(tmpdir(), 'voiceopsbench-native-'));
const pgBin = process.env.VOICEOPSBENCH_PG_BIN ??
  (windows && existsSync('C:/Program Files/PostgreSQL/17/bin') ? 'C:/Program Files/PostgreSQL/17/bin' : '');
const redisCommand = process.env.VOICEOPSBENCH_REDIS_SERVER ??
  (windows && existsSync('C:/Program Files/Redis/redis-server.exe') ?
    'C:/Program Files/Redis/redis-server.exe' : 'redis-server');

function pg(name) {
  return pgBin ? join(pgBin, name + (windows ? '.exe' : '')) : name;
}
function secret() { return randomBytes(24).toString('hex'); }

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  server.close();
  await once(server, 'close');
  return port;
}

async function untilReady(probe) {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (await probe()) return;
    await delay(100);
  }
  throw new Error('Dedicated local service did not become ready.');
}

function command(file, args, options = {}) {
  return spawnSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 15_000, ...options });
}

function service(file, args) {
  const proc = spawn(file, args, { cwd: root, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '';
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (chunk) => { log = (log + chunk).slice(-2000); });
  const closed = new Promise((resolve) => {
    proc.once('exit', resolve);
    proc.once('error', (error) => { log += error.code; resolve(); });
  });
  return {
    status() { return { pid: proc.pid, alive: proc.pid !== undefined && proc.exitCode === null, log }; },
    async stop() {
      if (proc.pid !== undefined && proc.exitCode === null) proc.kill();
      await closed;
      assert.equal(proc.exitCode === null && proc.signalCode === null && proc.pid !== undefined, false);
    },
  };
}

test('isolated PostgreSQL and Redis back the live VOICE-001 incident', async (context) => {
  const pgPort = await freePort();
  const redisPort = await freePort();
  const storage = nativeConfig({
    VOICEOPSBENCH_STORAGE: 'postgres-redis',
    VOICEOPSBENCH_PG_PORT: String(pgPort),
    VOICEOPSBENCH_REDIS_PORT: String(redisPort),
    VOICEOPSBENCH_PSQL: pg('psql'),
    VOICEOPSBENCH_PG_OWNER_PASSWORD: secret(),
    VOICEOPSBENCH_PG_TARGET_PASSWORD: secret(),
    VOICEOPSBENCH_PG_VERIFIER_PASSWORD: secret(),
    VOICEOPSBENCH_REDIS_PASSWORD: secret(),
  });
  const cluster = join(root, 'pg');
  mkdirSync(cluster);
  const ownerSecret = join(root, 'owner-key');
  writeFileSync(ownerSecret, storage.owner.password + '\n', { mode: 0o600 });
  const initialized = command(pg('initdb'), ['-D', cluster, '-U', storage.owner.user,
    '--auth-host=scram-sha-256', '--auth-local=scram-sha-256', '--locale=C', '--encoding=UTF8',
    '--pwfile=' + ownerSecret, '--no-instructions'], { timeout: 60_000 });
  unlinkSync(ownerSecret);
  assert.equal(initialized.status, 0, initialized.error?.code ?? initialized.stderr);
  const config = join(root, 'redis.conf');
  writeFileSync(config, ['bind 127.0.0.1', 'port ' + redisPort, 'save ""', 'appendonly no',
    'requirepass ' + storage.redis.password, ''].join('\n'), { mode: 0o600 });

  const pgArgs = ['-D', cluster, '-h', '127.0.0.1', '-p', String(pgPort), '-c', 'max_connections=16'];
  if (!windows) pgArgs.push('-k', root);
  const postgres = service(pg('postgres'), pgArgs);
  const redis = service(redisCommand, [config]);
  try {
    function psql(connection, input) {
      return command(pg('psql'), ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
        input, env: { ...process.env, PGHOST: '127.0.0.1', PGPORT: String(pgPort), PGDATABASE: 'postgres',
          PGUSER: connection.user, PGPASSWORD: connection.password, PGCONNECT_TIMEOUT: '1' },
      });
    }
    await untilReady(() => postgres.status().alive && psql(storage.owner, 'SELECT 1;').stdout?.trim() === '1');
    const setup = psql(storage.owner,
      `CREATE ROLE vob_target LOGIN PASSWORD '${storage.target.password}';
       CREATE ROLE vob_verifier LOGIN PASSWORD '${storage.verifier.password}';`);
    assert.equal(setup.status, 0, 'Creating dedicated test roles failed.');
    const temporary = liveSessions(storage.redis, 'vob_' + '0'.repeat(32));
    await untilReady(async () => {
      if (!redis.status().alive) return false;
      try { return await temporary.preserve([], 0); } catch { return false; }
    });

    const runs = join(root, 'runs');
    const opts = { taskId: 'VOICE-001', seed: 11, root: runs, storage };
    const [good, bad] = await Promise.all([
      runIncident({ ...opts, mode: 'reference' }), runIncident({ ...opts, mode: 'negative_control' }),
    ]);
    for (const run of [good, bad]) {
      const evidence = JSON.parse(readFileSync(join(run.directory, 'operator', 'probes.json'), 'utf8'));
      assert.deepEqual(evidence.errors, [], JSON.stringify(evidence.errors));
      assert.equal(evidence.windows.verification.live_cache_intact, true);
      assert.equal(evidence.windows.sustain.live_cache_intact, true);
      assert.equal(run.manifest.storage_profile, 'postgres-redis');
      const schema = schemaName(run.manifest.run_id);
      assert.equal(psql(storage.verifier, `SELECT count(*) FROM ${schema}.turns;`).stdout.trim(), '300');
      const write = psql(storage.verifier, `UPDATE ${schema}.sessions SET status = 'closed';`);
      assert.notEqual(write.status, 0);
      assert.match(write.stderr, /permission denied/i);
      const cache = liveSessions(storage.redis, schema);
      assert.deepEqual(await cache.list([{ tenant: 'tenant-0', session_id: 'session-00' }]), []);
      const trajectory = readFileSync(join(run.directory, 'trajectory.jsonl'), 'utf8');
      assert.ok(!trajectory.includes(storage.redis.password));
      assert.ok(!trajectory.includes(storage.owner.password));
    }
    assert.equal(good.manifest.strict_pass, true);
    assert.equal(good.manifest.metrics.verification.completed, 100);
    assert.equal(bad.manifest.strict_pass, false);
    assert.equal(bad.manifest.metrics.verification.completed, 0);
    context.diagnostic('Local native run artifacts: ' + runs);
  } finally {
    await Promise.all([redis.stop(), postgres.stop()]);
    unlinkSync(config);
  }
});

