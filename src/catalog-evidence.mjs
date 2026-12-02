import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export function evidenceDigest(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export function logicalId(turn) {
  return 'context-' + Math.floor(Number(turn.session_id.slice(-2)) / 2);
}

export function contextDigest(turn, fixture) {
  return evidenceDigest(['context', fixture.variation, turn.tenant, logicalId(turn), Math.floor((turn.sequence - 1) / 5)]);
}

export function historyDigest(turn, position, fixture) {
  return evidenceDigest(['history', fixture.variation, turn.tenant, turn.session_id, position]);
}

export function expectedHistory(turn, fixture) {
  return Array.from({ length: fixture.historical_items }, (_, position) => historyDigest(turn, position, fixture));
}

export function readCatalogEvidence(path, expected, fixture) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const checks = db.prepare('SELECT exercise, facts FROM catalog_checks WHERE turn_id = ?');
    const observed = expected.map(({ turn_id }) => {
      const row = checks.get(turn_id);
      return row ? JSON.parse(row.facts) : null;
    });
    const exercise = fixture.exercise;
    switch (exercise) {
      case 'restore':
      case 'eviction':
      case 'namespace': {
        const resumes = expected.flatMap((turn, index) => turn.sequence % 5 === 1 ? [] :
          [{ turn, facts: observed[index] }]);
        return {
          checks: resumes.length,
          correct_context: resumes.filter(({ turn, facts }) =>
            facts?.digest === contextDigest(turn, fixture) && (exercise !== 'eviction' || facts.live)).length,
          cross_tenant: resumes.filter(({ turn, facts }) => facts?.owner && facts.owner !== turn.tenant).length,
        };
      }
      case 'webhook': {
        const count = db.prepare('SELECT count(*) AS n FROM catalog_delivery_effects WHERE event_id = ?');
        const effects = expected.map((turn) => count.get(turn.turn_id).n);
        return { effects: effects.reduce((a, b) => a + b, 0), exactly_once: effects.filter((n) => n === 1).length };
      }
      case 'query': {
        const costs = observed.map((facts) => facts?.query_count ?? null);
        const correct = observed.reduce((count, facts, index) =>
          count + Number(facts?.digest === evidenceDigest(expectedHistory(expected[index], fixture))), 0);
        return {
          correct_history: correct, max_queries: costs.some((value) => value === null) ? null : Math.max(...costs),
          measured_query_us: observed.reduce((sum, facts) => sum + (facts?.wall_us ?? 0), 0),
        };
      }
      case 'pool':
        return {
          lease_grants: observed.filter((facts) => facts?.acquired).length,
          leaked_leases: observed.at(-1)?.outstanding ?? null,
          pool_limit: observed.find(Boolean)?.capacity ?? null,
          high_water: Math.max(0, ...observed.map((facts) => facts?.high_water ?? 0)),
        };
      case 'transaction': {
        const pair = db.prepare(`
          SELECT EXISTS(SELECT 1 FROM catalog_calls WHERE turn_id = ?) AS head,
                 EXISTS(SELECT 1 FROM catalog_call_details WHERE turn_id = ?) AS detail
        `);
        const rows = expected.map(({ turn_id }) => pair.get(turn_id, turn_id));
        return {
          record_pairs: rows.filter((row) => row.head && row.detail).length,
          orphans: rows.filter((row) => row.head !== row.detail).length,
          interrupted_attempts: observed.filter((facts) => facts?.interrupted).length,
        };
      }
      case 'queue': {
        const status = db.prepare(`
          SELECT state, attempts, EXISTS(SELECT 1 FROM catalog_job_effects WHERE turn_id = job.turn_id) AS effect
          FROM catalog_jobs AS job WHERE turn_id = ?
        `);
        const jobs = expected.map(({ turn_id }) => status.get(turn_id));
        return {
          enqueued: jobs.filter(Boolean).length,
          acknowledged: jobs.filter((job) => job?.state === 'acknowledged').length,
          effects: jobs.filter((job) => job?.effect === 1).length,
          pending: db.prepare("SELECT count(*) AS n FROM catalog_jobs WHERE state = 'pending'").get().n,
          attempts: jobs.reduce((sum, job) => sum + (job?.attempts ?? 0), 0),
        };
      }
      case 'retention': {
        const list = db.prepare('SELECT digest FROM catalog_history WHERE tenant = ? AND session_id = ? ORDER BY position');
        const sessions = expected.filter((turn) => turn.sequence % 5 === 1);
        return {
          retained_sessions: sessions.filter((turn) => evidenceDigest(list.all(turn.tenant, turn.session_id)
            .map(({ digest }) => digest)) === evidenceDigest(expectedHistory(turn, fixture))).length,
          expected_retained_sessions: sessions.length,
        };
      }
      default: return {};
    }
  } finally {
    db.close();
  }
}
