import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { check } from './contracts.mjs';
import { hash } from './tasks.mjs';

const MIGRATION = new URL('../migrations/001-offline.sql', import.meta.url);

export function openStore(databasePath) {
  const database = new DatabaseSync(databasePath, { enableForeignKeyConstraints: true });
  database.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=2000;');
  database.exec(readFileSync(MIGRATION, 'utf8'));
  const createSession = database.prepare(
    "INSERT INTO sessions (tenant, session_id, call_id, status, protected) VALUES (?, ?, ?, 'active', ?) ON CONFLICT DO NOTHING",
  );
  const updateSession = database.prepare(
    'UPDATE sessions SET last_sequence = ? WHERE tenant = ? AND session_id = ? AND last_sequence < ?',
  );
  const findTurn = database.prepare('SELECT request_hash, observation FROM turns WHERE turn_id = ?');
  const insertTurn = database.prepare(
    'INSERT INTO turns (turn_id, tenant, session_id, sequence, request_hash, observation) VALUES (?, ?, ?, ?, ?, ?)',
  );

  return {
    protectBatch(sessions) {
      for (const session of sessions) createSession.run(session.tenant, session.session_id, session.call_id, 1);
    },
    findBatch(turns) {
      return turns.map((turn) => this.find(turn));
    },
    find(turn) {
      const existing = findTurn.get(turn.turn_id);
      if (!existing) return undefined;
      check(existing.request_hash === hash(turn), 'idempotency_conflict', 'Turn ID payload changed.');
      return JSON.parse(existing.observation);
    },
    appendBatch(batch) {
      database.exec('BEGIN IMMEDIATE');
      try {
        for (const { turn, observation } of batch) {
          createSession.run(turn.tenant, turn.session_id, turn.call_id, 0);
          insertTurn.run(turn.turn_id, turn.tenant, turn.session_id, turn.sequence, hash(turn), JSON.stringify(observation));
          const update = updateSession.run(turn.sequence, turn.tenant, turn.session_id, turn.sequence);
          check(update.changes === 1, 'sequence_conflict', 'Session turn sequence did not advance.');
        }
        database.exec('COMMIT');
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
    sessions(limit) {
      return database.prepare('SELECT tenant, session_id, status, last_sequence FROM sessions ORDER BY tenant, session_id LIMIT ?')
        .all(limit).map((row) => ({ ...row }));
    },
    close() { database.close(); },
  };
}

export function readDurableEvidence(databasePath, turnIds) {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const turn = database.prepare('SELECT request_hash, observation FROM turns WHERE turn_id = ?');
    return {
      turns: turnIds.map((id) => turn.get(id)).filter(Boolean).map((row) => ({
        request_hash: row.request_hash, observation: JSON.parse(row.observation),
      })),
      protected: database.prepare('SELECT tenant, session_id, call_id, status, last_sequence FROM sessions WHERE protected = 1 ORDER BY tenant, session_id')
        .all().map((row) => ({ ...row })),
    };
  } finally {
    database.close();
  }
}

