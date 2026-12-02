import { openCatalogOperations } from './catalog-target.mjs';
import { deniedTurn, reportTargetObservations } from './catalog-observations.mjs';
import { processTurn } from './pipeline.mjs';
import { openStore } from './store.mjs';
import { openPostgres } from './postgres.mjs';
import { liveSessions } from './redis.mjs';
import { check } from './contracts.mjs';

const [, , databasePath] = process.argv;
let store;
let catalog;
let cache;
const localSessions = new Map();
const diagnostics = [];
let config;
let fault;
let revision = 1;
let dropEvery = 0;

function summarize() {
  const stages = ['stt', 'llm', 'tts'].map((service) => {
    const providers = {};
    for (const turn of diagnostics) {
      for (const stage of turn.trace.filter((item) => item.service === service)) {
        const provider = providers[stage.provider] ??= { attempts: 0, errors: 0, timeouts: 0 };
        provider.attempts++;
        if (stage.status !== 'ok') provider.errors++;
        if (stage.status === 'timeout') provider.timeouts++;
      }
    }
    return { service, providers };
  });
  const completed = diagnostics.filter((turn) => turn.terminal === 'complete');
  const ordered = completed.map((turn) => turn.first_audio_ms).sort((a, b) => a - b);
  return {
    accepted: diagnostics.length,
    completed: completed.length,
    successful_first_audio_p95_ms: ordered[Math.ceil(0.95 * ordered.length) - 1] ?? null,
    stages,
    ...(fault.catalog ? { ...reportTargetObservations(diagnostics, config), operations: catalog?.metrics() ?? {} } : {}),
  };
}

async function updateLive(sessions) {
  const changed = sessions.filter((row) => !localSessions.has(row.session_id) ||
    row.last_sequence >= localSessions.get(row.session_id).last_sequence);
  if (cache) await cache.write(changed);
  for (const session of changed) localSessions.set(session.session_id, session);
}

const operations = {
  async init({ initialConfig, injectedFault, protectedSessions, fixtureDropEvery, storage }) {
    check(config === undefined, 'target_state', 'Target already initialized.');
    config = initialConfig;
    fault = injectedFault;
    dropEvery = fixtureDropEvery;
    store = storage ? openPostgres(storage.target, storage.schema) : openStore(databasePath);
    cache = storage ? liveSessions(storage.redis, storage.schema) : null;
    if (fault.catalog?.exercise) catalog = openCatalogOperations(databasePath, fault.catalog);
    store.protectBatch(protectedSessions);
    await updateLive(protectedSessions.map((row) => ({ ...row, status: 'active', last_sequence: 0 })));
    return { ready: true, storage: storage ? 'postgres-redis' : 'sqlite', revision };
  },
  async workload({ turns }) {
    diagnostics.length = 0;
    const admitted = turns.filter((_, index) => !dropEvery || (index + 1) % dropEvery !== 0);
    const previous = store.findBatch(admitted);
    const computed = new Map();
    if (catalog) {
      const pending = admitted.filter((_, index) => previous[index] === undefined);
      const operations = await catalog.process(pending, config, (turn) => processTurn(turn, config, fault), deniedTurn);
      for (const observation of operations) computed.set(observation.turn_id, observation);
    }
    const accepted = [];
    const novel = [];
    const sessions = new Map();
    for (let index = 0; index < admitted.length; index += 20) {
      const round = admitted.slice(index, index + 20);
      const batch = await Promise.all(round.map(async (turn, offset) => {
        const prior = previous[index + offset];
        return { turn, observation: prior ?? computed.get(turn.turn_id) ?? await processTurn(turn, config, fault), existing: prior !== undefined };
      }));
      for (const { turn, observation, existing } of batch) {
        accepted.push(observation);
        if (!existing) novel.push({ turn, observation });
        const { tenant, session_id, call_id, sequence } = turn;
        const previous = sessions.get(session_id);
        if (!previous || sequence > previous.last_sequence) {
          sessions.set(session_id, { tenant, session_id, call_id, status: 'active', last_sequence: sequence });
        }
      }
    }
    store.appendBatch(novel);
    await updateLive([...sessions.values()]);
    diagnostics.push(...accepted);
    return { observations: accepted };
  },
  metrics() { return summarize(); },
  logs({ service, limit }) {
    const stages = diagnostics.flatMap((turn) => turn.trace.filter((stage) => stage.service === service && stage.status !== 'ok')
      .map(({ provider, attempt, status }) => ({ trace_id: turn.turn_id, service, provider, attempt, status })));
    const annotation = fault.catalog?.log?.service === service ? [fault.catalog.log] : [];
    return [...annotation, ...stages].slice(0, limit);
  },
  trace({ trace_id }) {
    const turn = diagnostics.find((item) => item.turn_id === trace_id);
    return turn ? { trace_id, terminal: turn.terminal, first_audio_ms: turn.first_audio_ms, stages: turn.trace } : null;
  },
  async sessions({ limit }) {
    const ids = [...localSessions.values()].sort((a, b) => a.session_id.localeCompare(b.session_id)).slice(0, limit);
    const rows = cache ? await cache.list(ids) : ids;
    return rows.map(({ tenant, session_id, status, last_sequence }) => ({ tenant, session_id, status, last_sequence }));
  },
  config({ service }) {
    check(Object.hasOwn(config, service), 'unsupported_config', 'Service has no mutable configuration in this run.');
    return { service, revision, values: config[service] };
  },
  change({ service, patch, expected_revision }) {
    check(Object.hasOwn(config, service), 'unsupported_config', 'Service has no mutable configuration in this run.');
    check(expected_revision === revision, 'revision_conflict', 'Refresh configuration before another write.');
    const previous = { revision, values: config[service] };
    config[service] = { ...config[service], ...patch };
    revision++;
    return { service, revision, values: config[service], previous };
  },
  weight({ service, provider, weight, expected_revision }) {
    const weights = Object.fromEntries(Object.keys(config[service].weights).map((name) =>
      [name, name === provider ? weight : 100 - weight]));
    return operations.change({ service, patch: { weights }, expected_revision });
  },
};

let pending = Promise.resolve();
process.on('message', ({ id, op, args }) => {
  pending = pending.then(async () => {
    try {
      check(Object.hasOwn(operations, op), 'target_operation', 'Unknown internal operation.');
      const value = await operations[op](args);
      process.send?.({ id, value });
    } catch (error) {
      // The parent gets an explicit failure. Internal paths and raw SQL errors stay out of tool results.
      const code = ['revision_conflict', 'idempotency_conflict', 'sequence_conflict', 'unsupported_config'].includes(error.code)
        ? error.code : 'target_error';
      process.send?.({ id, error: { code, message: error.message } });
    }
  });
});
process.on('disconnect', () => {
  catalog?.close();
  store?.close();
  process.exit(0);
});

