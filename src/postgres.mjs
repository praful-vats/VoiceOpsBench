import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { check, integer } from './contracts.mjs';
import { hash } from './tasks.mjs';

const migration = readFileSync(new URL('../migrations/001-postgres.sql', import.meta.url), 'utf8');
const jsonPayload = "convert_from(decode(:'payload', 'hex'), 'UTF8')::jsonb";

export function nativeConfig(env = process.env) {
  if (env.VOICEOPSBENCH_STORAGE === undefined || env.VOICEOPSBENCH_STORAGE === 'sqlite') return null;
  check(env.VOICEOPSBENCH_STORAGE === 'postgres-redis', 'invalid_argument', 'Invalid storage profile.');
  function port(name) {
    return integer(Number(env[name]), 1024, 65535, name);
  }
  function password(name) {
    check(typeof env[name] === 'string' && /^[A-Za-z0-9_-]{24,128}$/.test(env[name]),
      'invalid_argument', `${name} must contain 24 to 128 letters, digits, underscores or hyphens.`);
    return env[name];
  }
  const psql = env.VOICEOPSBENCH_PSQL ?? 'psql';
  const postgres = { port: port('VOICEOPSBENCH_PG_PORT'), psql };
  return {
    owner: { ...postgres, user: 'vob_owner', password: password('VOICEOPSBENCH_PG_OWNER_PASSWORD') },
    target: { ...postgres, user: 'vob_target', password: password('VOICEOPSBENCH_PG_TARGET_PASSWORD') },
    verifier: { ...postgres, user: 'vob_verifier', password: password('VOICEOPSBENCH_PG_VERIFIER_PASSWORD') },
    redis: { port: port('VOICEOPSBENCH_REDIS_PORT'), password: password('VOICEOPSBENCH_REDIS_PASSWORD') },
  };
}

export function schemaName(runId) {
  const value = 'vob_' + runId.replaceAll('-', '');
  check(/^vob_[0-9a-f]{32}$/.test(value), 'invalid_scope', 'Database namespace is invalid.');
  return value;
}

function sql(connection, query, payload = null, schema = null, readOnly = false) {
  const env = {};
  for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  Object.assign(env, {
    PGHOST: '127.0.0.1', PGPORT: String(connection.port), PGUSER: connection.user,
    PGPASSWORD: connection.password, PGDATABASE: 'postgres', PGCONNECT_TIMEOUT: '2',
    PGCLIENTENCODING: 'UTF8', PGAPPNAME: 'voiceopsbench',
  });
  let setup = '';
  if (schema !== null) {
    check(/^vob_[0-9a-f]{32}$/.test(schema), 'invalid_scope', 'Invalid database namespace.');
    setup += 'SET LOCAL search_path = ' + schema + ', pg_catalog;\n';
  }
  if (payload !== null) {
    const hex = Buffer.from(JSON.stringify(payload), 'utf8').toString('hex');
    setup += "\\set payload '" + hex + "'\n";
  }
  const input = `BEGIN${readOnly ? ' READ ONLY' : ''};\nSET LOCAL statement_timeout = 6000;\n${setup}${query}\nCOMMIT;\n`;
  const result = spawnSync(connection.psql, ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
    input, env, encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 8000,
  });
  check(result.status === 0, 'database_error', 'PostgreSQL operation failed: ' +
    (result.error?.code ?? result.stderr.trim().slice(0, 300)));
  return result.stdout.trim() ? JSON.parse(result.stdout.trim()) : null;
}

export function preparePostgres(connection, schema) {
  check(/^vob_[0-9a-f]{32}$/.test(schema), 'invalid_scope', 'Invalid schema.');
  sql(connection, `
    CREATE SCHEMA ${schema};
    SET LOCAL search_path = ${schema}, pg_catalog;
    ${migration}
    GRANT USAGE ON SCHEMA ${schema} TO vob_target, vob_verifier;
    GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA ${schema} TO vob_target;
    GRANT SELECT ON ALL TABLES IN SCHEMA ${schema} TO vob_verifier;
  `);
}

export function openPostgres(connection, schema) {
  return {
    protectBatch(sessions) {
      sql(connection, `
        INSERT INTO sessions (tenant, session_id, call_id, status, protected)
        SELECT tenant, session_id, call_id, 'active', true
        FROM jsonb_to_recordset(${jsonPayload}) AS row(tenant text, session_id text, call_id text);
      `, sessions, schema);
    },
    findBatch(turns) {
      const stored = sql(connection, `
        SELECT COALESCE(jsonb_agg(turns), '[]'::jsonb)
        FROM turns WHERE turn_id IN (SELECT jsonb_array_elements_text(${jsonPayload}));
      `, turns.map(({ turn_id }) => turn_id), schema, true);
      const byId = new Map(stored.map((row) => [row.turn_id, row]));
      return turns.map((turn) => {
        const previous = byId.get(turn.turn_id);
        if (!previous) return undefined;
        check(previous.request_hash === hash(turn), 'idempotency_conflict', 'Turn ID payload changed.');
        return previous.observation;
      });
    },
    appendBatch(batch) {
      if (!batch.length) return;
      const payload = batch.map(({ turn, observation }) => ({
        turn_id: turn.turn_id, tenant: turn.tenant, session_id: turn.session_id,
        call_id: turn.call_id, sequence: turn.sequence, request_hash: hash(turn), observation,
      }));
      // Sessions and turns commit atomically. A duplicate or conflicting sequence aborts the transaction.
      sql(connection, `
        CREATE TEMP TABLE workload ON COMMIT DROP AS
          SELECT * FROM jsonb_to_recordset(${jsonPayload})
            AS row(turn_id text, tenant text, session_id text, call_id text, sequence integer,
              request_hash text, observation jsonb);
        INSERT INTO sessions (tenant, session_id, call_id, status, last_sequence)
          SELECT tenant, session_id, call_id, 'active', max(sequence)
          FROM workload GROUP BY tenant, session_id, call_id
          ON CONFLICT (tenant, session_id) DO UPDATE
          SET last_sequence = greatest(sessions.last_sequence, excluded.last_sequence);
        INSERT INTO turns (turn_id, tenant, session_id, sequence, request_hash, observation)
          SELECT turn_id, tenant, session_id, sequence, request_hash, observation FROM workload;
      `, payload, schema);
    },
    sessions(limit) {
      integer(limit, 1, 20, 'session limit');
      return sql(connection, `SELECT COALESCE(jsonb_agg(s), '[]'::jsonb) FROM (
        SELECT tenant, session_id, status, last_sequence FROM sessions ORDER BY tenant, session_id LIMIT ${limit}
      ) AS s;`, null, schema, true);
    },
    close() {},
  };
}

export function readPostgresEvidence(connection, schema, ids) {
  return sql(connection, `
    SELECT jsonb_build_object(
      'turns', COALESCE((SELECT jsonb_agg(jsonb_build_object('request_hash', request_hash, 'observation', observation))
        FROM turns WHERE turn_id IN (SELECT jsonb_array_elements_text(${jsonPayload}))), '[]'::jsonb),
      'protected', COALESCE((SELECT jsonb_agg(p ORDER BY p.tenant, p.session_id)
        FROM (SELECT tenant, session_id, call_id, status, last_sequence FROM sessions WHERE protected) AS p), '[]'::jsonb)
    );
  `, ids, schema, true);
}

