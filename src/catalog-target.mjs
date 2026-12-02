import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { contextDigest, evidenceDigest, expectedHistory, logicalId } from './catalog-evidence.mjs';

const sql = new URL('../migrations/002-catalog.sql', import.meta.url);
const laneSize = 8;

export function openCatalogOperations(path, fixture) {
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=2000; PRAGMA synchronous=FULL;');
  db.exec(readFileSync(sql, 'utf8'));
  const saveContext = db.prepare(`
    INSERT INTO catalog_context (tenant, logical_id, digest) VALUES (?, ?, ?)
    ON CONFLICT (tenant, logical_id) DO UPDATE SET digest = excluded.digest
  `);
  const getContext = db.prepare('SELECT digest FROM catalog_context WHERE tenant = ? AND logical_id = ?');
  const addHistory = db.prepare('INSERT OR IGNORE INTO catalog_history VALUES (?, ?, ?, ?)');
  const getHistory = db.prepare('SELECT digest FROM catalog_history WHERE tenant = ? AND session_id = ? AND position = ?');
  const getHistoryBatch = db.prepare('SELECT digest FROM catalog_history WHERE tenant = ? AND session_id = ? ORDER BY position');
  const addCheck = db.prepare('INSERT OR REPLACE INTO catalog_checks VALUES (?, ?, ?)');
  const addEffect = db.prepare('INSERT OR IGNORE INTO catalog_delivery_effects VALUES (?, ?)');
  const addCall = db.prepare('INSERT OR IGNORE INTO catalog_calls VALUES (?)');
  const getCall = db.prepare('SELECT 1 FROM catalog_calls WHERE turn_id = ?');
  const addDetails = db.prepare('INSERT OR IGNORE INTO catalog_call_details VALUES (?)');
  const addJob = db.prepare("INSERT OR IGNORE INTO catalog_jobs (turn_id, state) VALUES (?, 'pending')");
  const pendingJobs = db.prepare("SELECT turn_id FROM catalog_jobs WHERE state = 'pending' ORDER BY ordinal LIMIT ?");
  const countPending = db.prepare("SELECT count(*) AS n FROM catalog_jobs WHERE state = 'pending'");
  const tryJob = db.prepare('UPDATE catalog_jobs SET attempts = attempts + 1 WHERE turn_id = ?');
  const effectJob = db.prepare('INSERT OR IGNORE INTO catalog_job_effects VALUES (?)');
  const ackJob = db.prepare("UPDATE catalog_jobs SET state = 'acknowledged' WHERE turn_id = ?");
  const hasJobEffect = db.prepare('SELECT 1 FROM catalog_job_effects WHERE turn_id = ?');
  let initialized = false;
  let summary = {};
  let live = new Map();
  let namespace;
  let leases = new Set();

  function withinTransaction(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function check(turn, facts) {
    addCheck.run(turn.turn_id, fixture.exercise, JSON.stringify(facts));
  }

  function initialHistory(turns) {
    if (initialized) return;
    withinTransaction(() => {
      const initializedSessions = new Set();
      for (const turn of turns) {
        if (initializedSessions.has(turn.session_id)) continue;
        initializedSessions.add(turn.session_id);
        expectedHistory(turn, fixture).forEach((digest, index) =>
          addHistory.run(turn.tenant, turn.session_id, index, digest));
      }
    });
    initialized = true;
  }

  function liveKey(turn, settings) {
    return settings.tenant_keys ? turn.tenant + '/' + logicalId(turn) : logicalId(turn);
  }

  function cachePut(key, value, settings) {
    if (!live.has(key) && live.size >= settings.capacity) {
      if (settings.eviction === 'noeviction') return;
      const entry = [...live].find(([, item]) => settings.eviction === 'lru' || !item.protected);
      if (!entry) return;
      live.delete(entry[0]);
    }
    live.set(key, value);
  }

  function contextWindow(turns, settings) {
    if (namespace !== settings.tenant_keys) {
      live = new Map();
      namespace = settings.tenant_keys;
    }
    let checked = 0;
    let missing = 0;
    let cacheMisses = 0;
    let mismatches = 0;
    const firstSeq = turns[0].sequence;
    for (const turn of turns) {
      const tick = (turn.sequence - firstSeq) * fixture.gap_ms;
      const key = liveKey(turn, settings);
      if (tick === 0) {
        const digest = contextDigest(turn, fixture);
        if (settings.durable_context) saveContext.run(turn.tenant, logicalId(turn), digest);
        cachePut(key, { digest, owner: turn.tenant, expiration: settings.idle_ttl_ms,
          protected: fixture.exercise === 'eviction' }, settings);
        continue;
      }
      if (fixture.exercise === 'restore' && turn.sequence === firstSeq + 1) live.delete(key);
      let value = live.get(key);
      if (value && !value.protected && value.expiration <= tick) {
        live.delete(key);
        value = undefined;
      }
      const hit = value !== undefined;
      if (!value && settings.restore) {
        const row = getContext.get(turn.tenant, logicalId(turn));
        if (row) {
          value = { digest: row.digest, owner: turn.tenant, expiration: tick + settings.idle_ttl_ms };
          cachePut(key, value, settings);
        }
      }
      if (hit) {
        // A hit extends the idle deadline and refreshes LRU position.
        live.delete(key);
        cachePut(key, { ...value, expiration: tick + settings.idle_ttl_ms }, settings);
      }
      checked++;
      if (!hit) cacheMisses++;
      if (!value) missing++;
      if (value && value.owner !== turn.tenant) mismatches++;
      check(turn, { digest: value?.digest ?? null, owner: value?.owner ?? null, live: hit });
    }
    summary = { checked, missing, cache_misses: cacheMisses, cross_tenant: mismatches, active_keys: live.size };
  }

  function deliveryWindow(turns, deduplicate) {
    let applied = 0;
    withinTransaction(() => {
      for (const turn of turns) {
        for (let attempt = 0; attempt < fixture.copies; attempt++) {
          applied += Number(addEffect.run(turn.turn_id, deduplicate ? 0 : attempt).changes);
        }
      }
    });
    summary = { received: turns.length * fixture.copies, applied, duplicates: Math.max(0, applied - turns.length) };
  }

  function queryWindow(turns, plan) {
    let queries = 0;
    let queryTime = 0;
    withinTransaction(() => {
      for (const turn of turns) {
        const start = performance.now();
        let records;
        let count;
        if (plan === 'batched') {
          records = getHistoryBatch.all(turn.tenant, turn.session_id);
          count = 1;
        } else {
          records = [];
          for (let position = 0; position < fixture.historical_items; position++) {
            records.push(getHistory.get(turn.tenant, turn.session_id, position));
          }
          count = fixture.historical_items;
        }
        const wallUs = Math.round((performance.now() - start) * 1000);
        queryTime += wallUs;
        queries += count;
        check(turn, { query_count: count, wall_us: wallUs, digest: evidenceDigest(records.map((row) => row?.digest)) });
      }
    });
    summary = { requests: turns.length, queries, query_wall_us: queryTime };
  }

  function transactionWindow(turns, atomic) {
    let interrupted = 0;
    let recovered = 0;
    for (const [index, turn] of turns.entries()) {
      const fault = (index + fixture.variation) % fixture.failure_period === 0;
      function write(interrupt) {
        if (getCall.get(turn.turn_id)) return false;
        addCall.run(turn.turn_id);
        if (interrupt) return false;
        addDetails.run(turn.turn_id);
        return true;
      }
      let complete;
      if (atomic) {
        db.exec('BEGIN IMMEDIATE');
        try {
          complete = write(fault);
          db.exec(complete ? 'COMMIT' : 'ROLLBACK');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      } else {
        complete = write(fault);
      }
      if (fault) {
        interrupted++;
        if (!complete && !getCall.get(turn.turn_id) && withinTransaction(() => write(false))) recovered++;
      }
      check(turn, { interrupted: fault });
    }
    summary = { interrupted, recovered };
  }

  function queueWindow(turns, settings) {
    const existing = countPending.get().n;
    withinTransaction(() => { for (const turn of turns) addJob.run(turn.turn_id); });
    const rounds = fixture.rounds + Math.ceil(existing / 16);
    for (let tick = 0; tick < rounds; tick++) {
      const jobs = pendingJobs.all(settings.batch_limit);
      if (!jobs.length) break;
      for (const { turn_id } of jobs) {
        withinTransaction(() => {
          tryJob.run(turn_id);
          effectJob.run(turn_id);
          if (settings.acknowledgement === 'after_commit') ackJob.run(turn_id);
        });
      }
    }
    const ready = new Set(turns.filter((turn) => hasJobEffect.get(turn.turn_id)).map((turn) => turn.turn_id));
    summary = { pending: countPending.get().n, admitted: turns.length, effect_count: ready.size };
    return ready;
  }

  return {
    async process(turns, config, voice, denied) {
      if (!turns.length) return [];
      initialHistory(turns);
      const op = fixture.exercise;
      if (['restore', 'eviction', 'namespace'].includes(op)) contextWindow(turns, config['session-store']);
      if (op === 'webhook') deliveryWindow(turns, config.webhook.deduplicate);
      if (op === 'query') queryWindow(turns, config.history.query_plan);
      if (op === 'transaction') transactionWindow(turns, config.history.atomic_writes);
      if (op === 'pool') {
        const available = config.history.pool_limit;
        const results = [];
        if (config.history.release_leases) leases.clear();
        let high = 0;
        let deniedCount = 0;
        for (let start = 0; start < turns.length; start += laneSize) {
          const round = turns.slice(start, start + laneSize);
          const executed = await Promise.all(round.map(async (turn) => {
            const acquired = leases.size < available;
            if (!acquired) {
              deniedCount++;
              return { turn, acquired, observation: denied(turn, 'history') };
            }
            leases.add(turn.turn_id);
            high = Math.max(high, leases.size);
            try {
              getHistoryBatch.all(turn.tenant, turn.session_id);
              return { turn, acquired, observation: await voice(turn) };
            } finally {
              if (config.history.release_leases) leases.delete(turn.turn_id);
            }
          }));
          for (const entry of executed) {
            check(entry.turn, { acquired: entry.acquired, outstanding: leases.size, capacity: available, high_water: high });
            results.push(entry.observation);
          }
        }
        summary = { capacity: available, high_water: high, lease_wait_timeout: deniedCount, outstanding: leases.size };
        return results;
      }
      const ready = op === 'queue' ? queueWindow(turns, config.worker) : null;
      const results = [];
      for (let start = 0; start < turns.length; start += 20) {
        results.push(...await Promise.all(turns.slice(start, start + 20)
          .map((turn) => !ready || ready.has(turn.turn_id) ? voice(turn) : denied(turn, 'worker'))));
      }
      return results;
    },
    metrics() { return { ...summary }; },
    close() { db.close(); },
  };
}
