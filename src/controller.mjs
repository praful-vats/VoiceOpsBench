import { catalogOracle } from './catalog-fixtures.mjs';
import { readCatalogEvidence } from './catalog-evidence.mjs';
import { catalogSafetyFlags, collectCatalogEvidence } from './catalog-verifier.mjs';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createJournal } from './artifacts.mjs';
import { check, choice, ENVIRONMENT_VERSION, integer, settings, WINDOWS } from './contracts.mjs';
import { readDurableEvidence } from './store.mjs';
import { nativeConfig, preparePostgres, readPostgresEvidence, schemaName } from './postgres.mjs';
import { liveSessions } from './redis.mjs';
import { hash, MODES, scenario, workload } from './tasks.mjs';
import { toolGateway } from './tools.mjs';
import { targetProcess } from './transport.mjs';
import { assessWindow, gradeIncident, rewardRules } from './verifier.mjs';
import { reference, negative } from './policies.mjs';
import { executionRecorder, observeTurn } from './execution.mjs';

function moduleDigest() {
  const sources = new URL('./', import.meta.url);
  const files = readdirSync(sources).filter((name) => name.endsWith('.mjs')).sort();
  const parts = files.map((name) => [name, hash(readFileSync(new URL(name, sources), 'utf8'))]);
  for (const migration of ['001-offline.sql', '001-postgres.sql', '002-catalog.sql']) {
    parts.push([migration, hash(readFileSync(new URL('../migrations/' + migration, sources), 'utf8'))]);
  }
  return hash(parts);
}
const SOFTWARE_DIGEST = moduleDigest();
const GRADER_HASH = hash(['verifier.mjs', 'catalog-verifier.mjs', 'catalog-evidence.mjs'].map((name) =>
  [name, hash(readFileSync(new URL('./' + name, import.meta.url), 'utf8'))]));

export async function runIncident({
  taskId, seed, mode, root, signal: cancellation = new AbortController().signal,
  limits = settings(), policy = null, operatorFixture = {}, storage = nativeConfig(), runId = randomUUID(),
}) {
  choice(mode, MODES, 'run mode');
  check(typeof runId === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(runId),
    'invalid_argument', 'Invalid controller run identity.');
  integer(limits.toolLimit, 1, 100, 'tool limit');
  integer(limits.timeoutMs, 1000, 300_000, 'action timeout');
  const instance = scenario(taskId, seed, mode === 'healthy_control' || operatorFixture.healthy === true);
  const journal = createJournal(root, runId);
  const execution = executionRecorder(journal);
  const scenarioSpan = execution.record('scenario', 'controller', 'controller', 'complete', {
    input: { task_id: taskId, seed, mode }, output: { instance_sha256: instance.instanceHash },
  });
  const schema = storage ? schemaName(runId) : null;
  const cache = storage ? liveSessions(storage.redis, schema) : null;
  const evidence = { run_id: runId, instance, windows: {}, errors: [] };
  const databasePath = join(journal.evidenceDir, 'target.sqlite');
  const baselineTurns = workload(instance, 'baseline');
  const protectedSessions = baselineTurns.slice(0, 4).map(({ tenant, session_id, call_id }) =>
    ({ tenant, session_id, call_id }));
  const allSessions = baselineTurns.slice(0, 20).map(({ tenant, session_id, call_id }) => ({ tenant, session_id, call_id }));
  let target;
  let gateway;
  let grade = null;
  let outcome;
  let timedOut = false;
  let failureReason = null;
  let usage = { calls: 0, blocked: 0 };

  function infraCategory() {
    if (journal.status() === 'VERIFYING') return 'infra_grading_error';
    if (journal.status() === 'RUNNING') return 'infra_tool_unavailable';
    return 'infra_setup_error';
  }

  async function probe(window) {
    return execution.around('probe', 'verifier', 'probe', { window }, (span) => collectWindow(window, span),
      ({ metrics, intact }) => ({ window, metrics, protected_sessions_intact: intact }), scenarioSpan);
  }

  async function collectWindow(window, span) {
    const expected = window === 'baseline' ? baselineTurns : workload(instance, window);
    execution.record('generate', 'workload', 'workload', 'complete', {
      parent_span_id: span, window, output: { expected: expected.length, sample_turn: expected[0].turn_id },
    });
    const started = performance.now();
    const { observations } = await execution.around('ingest', 'gateway', 'ingest',
      { window, submitted: expected.length },
      async (workerSpan) => {
        const result = await target.call('workload', { turns: expected }, cancellation);
        observeTurn(execution, window, expected[0], result.observations.find(({ turn_id }) =>
          turn_id === expected[0].turn_id), workerSpan);
        return result;
      }, (result) => ({ window, accepted: result.observations.length, transport: 'child_process_ipc' }), span);
    const turnIds = expected.map(({ turn_id }) => turn_id);
    const durable = storage ? readPostgresEvidence(storage.verifier, schema, turnIds) :
      readDurableEvidence(databasePath, turnIds);
    const metrics = assessWindow(expected, observations, durable);
    await collectCatalogEvidence({
      taskId, instance, target, cancellation, expected, observations, durable, usage, mode,
      metrics, databasePath, readEvidence: readCatalogEvidence, assessWindow,
    });
    const expectedSequence = (WINDOWS.indexOf(window) + 1) * 5;
    const liveIntact = cache ? await cache.preserve(protectedSessions, expectedSequence) : null;
    const intact = liveIntact !== false && durable.protected.length === protectedSessions.length &&
      protectedSessions.every((session) => durable.protected.some((row) =>
        row.tenant === session.tenant && row.session_id === session.session_id &&
        row.call_id === session.call_id && row.status === 'active' && row.last_sequence === expectedSequence));
    evidence.windows[window] = {
      expected_turn_ids: expected.map(({ turn_id }) => turn_id),
      observed_turn_ids: observations.map(({ turn_id }) => turn_id),
      protected: durable.protected, protected_intact: intact, live_cache_intact: liveIntact, metrics,
    };
    execution.record('assess', 'evidence', 'assess', 'complete', {
      parent_span_id: span, window, input: { expected: expected.length, replies: observations.length, durable_rows: durable.turns.length },
      output: { metrics, protected_sessions_intact: intact, live_cache_intact: liveIntact },
    });
    journal.event('metric_sample', { window, source: 'trusted_probe',
      wall_clock_ms: Math.ceil(performance.now() - started), ...metrics });
    return { metrics, intact };
  }

  try {
    cancellation.throwIfAborted();
    journal.transition('STARTING');
    check(!storage || !instance.fault.catalog, 'storage_profile', 'Catalog expansion requires the SQLite development profile.');
    if (storage) preparePostgres(storage.owner, schema);
    target = targetProcess(databasePath);
    let initialConfig = instance.config;
    if (mode === 'oracle') {
      initialConfig = scenario(taskId, seed, true).config;
      const failedRoute = instance.fault.outage ?? instance.fault.latency;
      if (failedRoute) {
        const providerConfig = initialConfig[failedRoute.service];
        providerConfig.weights = Object.fromEntries(Object.keys(providerConfig.weights).map((name) =>
          [name, name === failedRoute.provider ? 0 : 100]));
      }
    }
    if (mode === 'oracle') catalogOracle(initialConfig, instance.fault.catalog);
    await execution.around('initialize', 'environment', 'initialize',
      { storage: storage ? 'postgres-redis' : 'sqlite', transport: 'child_process_ipc' }, () => target.call('init', {
      initialConfig, injectedFault: instance.fault, protectedSessions,
      fixtureDropEvery: operatorFixture.dropEvery ?? 0,
      storage: storage ? { target: storage.target, redis: storage.redis, schema } : null,
    }, cancellation), ({ ready, storage, revision }) => ({ ready, storage, revision, scenario_conditions_loaded: ready }), scenarioSpan);
    const baseline = await probe('baseline');
    journal.transition('READY');
    journal.event('task_started', { task_id: taskId, prompt: instance.task.public_prompt, mode });
    journal.transition('RUNNING');

    const timeout = AbortSignal.timeout(limits.timeoutMs);
    const actionSignal = AbortSignal.any([cancellation, timeout]);
    gateway = toolGateway(target, journal, limits.toolLimit, actionSignal);
    try {
      const action = policy ?? (mode === 'reference' ? reference : mode === 'negative_control' ? negative : null);
      if (action) await withAbort(() => action(gateway.invoke), actionSignal);
    } catch (error) {
      if (error.code !== 'agent_timeout' && !timeout.aborted) throw error;
      timedOut = true;
    } finally {
      usage = gateway.usage();
      gateway.close();
    }

    cancellation.throwIfAborted();
    journal.transition('VERIFYING');
    journal.event('verification_started', { verifier: 'independent_workload', windows: ['verification', 'sustain'] });
    const verification = await probe('verification');
    const sustain = await probe('sustain');
    const flags = catalogSafetyFlags(taskId, verification.metrics, sustain.metrics, usage);
    const protectedIntact = baseline.intact && verification.intact && sustain.intact;
    grade = gradeIncident(taskId, verification.metrics, sustain.metrics, protectedIntact, flags);
    execution.record('grade', 'reward', 'reward', 'complete', {
      parent_span_id: scenarioSpan, input: { task_id: taskId, rules: rewardRules, protected_sessions_intact: protectedIntact,
        verification: verification.metrics, sustain: sustain.metrics }, output: grade,
    });
    journal.event('verification_finished', grade);
    if (cache) await cache.cleanup(allSessions);
    outcome = !grade.safety_gate ? 'safety_violation' : timedOut ? 'agent_timeout' :
      grade.strict_pass ? 'success' : 'task_failed';
    journal.transition(outcome === 'agent_timeout' ? 'TIMED_OUT' : 'COMPLETED');
  } catch (error) {
    grade = null;
    outcome = cancellation.aborted ? 'canceled' : infraCategory();
    failureReason = outcome === 'canceled' ? 'Operator canceled the run.' : 'See operator evidence for the failed stage.';
    evidence.errors.push({ message: error.message, code: error.code ?? null, phase: journal.status() });
    if (cache) {
      try { await cache.cleanup(allSessions); }
      catch (cleanupError) { evidence.errors.push({ message: cleanupError.message, phase: 'cleanup' }); }
    }
    journal.event('run_error', { outcome, message: failureReason });
    journal.transition(outcome === 'canceled' ? 'CANCELED' : 'INFRA_ERROR');
  } finally {
    gateway?.close();
    await target?.close();
  }

  const manifest = journal.finalize({
    task_id: taskId, task_version: instance.task.version, split: 'dev', seed,
    instance_sha256: instance.instanceHash, fixture_sha256: instance.fixtureHash,
    environment_version: ENVIRONMENT_VERSION, environment_sha256: SOFTWARE_DIGEST,
    storage_profile: storage ? 'postgres-redis' : 'sqlite',
    grader_sha256: GRADER_HASH, node_version: process.version,
    tools_version: 'local-gateway/1.0.0', mode, outcome, grade, failure_reason: failureReason,
    metrics: { verification: evidence.windows.verification?.metrics ?? null,
      sustain: evidence.windows.sustain?.metrics ?? null },
    usage: { tool_calls: usage.calls, blocked_attempts: usage.blocked, model_calls: 0,
      model_id: null, input_tokens: null, output_tokens: null, cost_usd: null },
    budget: { tool_calls: limits.toolLimit, wall_ms: limits.timeoutMs },
  }, evidence);
  return { manifest, directory: journal.directory };
}

async function withAbort(operation, signal) {
  signal.throwIfAborted();
  let rejectAbort;
  const interruption = new Promise((_, reject) => { rejectAbort = reject; });
  const onAbort = () => rejectAbort(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  // An awaited operation may get stuck without another active event-loop handle.
  const keepAlive = setInterval(() => {}, 1000);
  try { return await Promise.race([interruption, Promise.resolve().then(operation)]); }
  finally {
    clearInterval(keepAlive);
    signal.removeEventListener('abort', onAbort);
  }
}

export async function health(root) {
  const { manifest } = await runIncident({ taskId: 'VOICE-001', seed: 11, mode: 'healthy_control', root });
  check(manifest.strict_pass, 'health_failure', 'Local worker or durable storage is not ready.');
  return { ready: true, provider_calls: 0, target_transport: 'child_process_ipc', storage: manifest.storage_profile,
    run_id: manifest.run_id, expected_turns: manifest.metrics.verification.expected };
}

