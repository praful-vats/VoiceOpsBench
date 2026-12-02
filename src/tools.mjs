import { OPERATION_SERVICES, OPERATION_SETTINGS } from './catalog-spec.mjs';
import { randomUUID } from 'node:crypto';
import { choice, check, ContractError, integer, MAX_TOOL_BYTES, record } from './contracts.mjs';
import { hash, PROVIDERS, SERVICES, TOOLS } from './tasks.mjs';
import { sourceRef } from './execution.mjs';

const CONFIG_SERVICES = ['gateway', 'stt', 'tts', ...OPERATION_SERVICES];
const PROVIDER_SERVICES = ['stt', 'tts'];

function normalized(name, args) {
  choice(name, TOOLS, 'tool');
  switch (name) {
    case 'list_services':
    case 'get_metrics':
      return record(args, []);
    case 'query_logs':
      record(args, ['service', 'limit']);
      choice(args.service, SERVICES, 'service');
      integer(args.limit, 1, 25, 'limit');
      return args;
    case 'inspect_config':
      record(args, ['service']);
      choice(args.service, CONFIG_SERVICES, 'service');
      return args;
    case 'inspect_trace':
      record(args, ['trace_id']);
      check(typeof args.trace_id === 'string' && /^[a-f0-9]{16}-[0-9]{1,2}-[0-4]$/.test(args.trace_id),
        'invalid_argument', 'Invalid trace identifier.');
      return args;
    case 'inspect_sessions':
      record(args, ['limit']);
      integer(args.limit, 1, 20, 'limit');
      return args;
    case 'set_provider_weight':
      record(args, ['service', 'provider', 'weight', 'expected_revision']);
      choice(args.service, PROVIDER_SERVICES, 'service');
      choice(args.provider, PROVIDERS, 'provider');
      integer(args.weight, 0, 100, 'weight');
      integer(args.expected_revision, 1, 101, 'revision');
      return args;
    case 'update_config': {
      record(args, ['service', 'patch', 'expected_revision']);
      choice(args.service, CONFIG_SERVICES, 'service');
      integer(args.expected_revision, 1, 101, 'revision');
      const patch = args.patch;
      check(patch !== null && typeof patch === 'object' && Object.getPrototypeOf(patch) === Object.prototype &&
        Object.keys(patch).length > 0, 'invalid_argument', 'A nonempty config patch is required.');
      for (const [key, value] of Object.entries(patch)) {
        const settings = OPERATION_SETTINGS[args.service];
        if (settings && Object.hasOwn(settings, key)) {
          const allowed = settings[key];
          if (Array.isArray(allowed)) choice(value, allowed, key);
          else integer(value, allowed.min, allowed.max, key);
          continue;
        }
        if (args.service === 'gateway') {
          choice(key, ['streaming', 'buffer_chunks'], 'configuration key');
          if (key === 'streaming') check(typeof value === 'boolean', 'invalid_argument', 'streaming must be boolean.');
          if (key === 'buffer_chunks') integer(value, 1, 12, key);
        } else {
          choice(args.service, PROVIDER_SERVICES, 'provider service');
          choice(key, ['deadline_ms', 'max_attempts', 'backoff_ms'], 'configuration key');
          if (key === 'deadline_ms') integer(value, 100, 650, key);
          if (key === 'max_attempts') integer(value, 1, 4, key);
          if (key === 'backoff_ms') integer(value, 0, 120, key);
        }
      }
      return args;
    }
  }
}

const OPERATIONS = new Map([
  ['get_metrics', 'metrics'], ['query_logs', 'logs'], ['inspect_trace', 'trace'], ['inspect_config', 'config'],
  ['inspect_sessions', 'sessions'], ['set_provider_weight', 'weight'], ['update_config', 'change'],
]);

export function toolGateway(target, journal, limit, signal) {
  const seen = new Map();
  let calls = 0;
  let blocked = 0;
  let configChanges = 0;
  let observedHealthy = false;
  let closed = false;

  async function invoke(name, args, requestId = randomUUID()) {
    if (closed) throw new ContractError('tool_unavailable', 'Tool capability expired.');
    if (calls >= limit) throw new ContractError('agent_timeout', 'Tool budget exhausted.');
    signal.throwIfAborted();
    calls++;
    const callId = randomUUID();
    let safeName = 'unsupported';
    let safeArgs = null;
    let fingerprint;
    let validationError;
    try {
      check(typeof requestId === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(requestId),
        'invalid_argument', 'Invalid request ID.');
      safeName = TOOLS.includes(name) ? name : 'unsupported';
      check(Buffer.byteLength(JSON.stringify(args) ?? '') <= MAX_TOOL_BYTES, 'invalid_argument', 'Tool input is too large.');
      safeArgs = structuredClone(normalized(name, args));
      fingerprint = hash([safeName, safeArgs]);
      check(!seen.has(requestId) || seen.get(requestId).fingerprint === fingerprint,
        'idempotency_conflict', 'Request ID already belongs to another operation.');
    } catch (error) {
      validationError = error;
    }

    journal.event('tool_requested', { call_id: callId, name: safeName, arguments: safeArgs, source: sourceRef('tools') });
    const started = performance.now();
    try {
      if (validationError) throw validationError;
      if (seen.has(requestId)) {
        const previous = await seen.get(requestId).completion;
        return journalResult(previous);
      }
      const completion = perform();
      seen.set(requestId, { fingerprint, completion });
      return journalResult(await completion);
    } catch (error) {
      if (error.code === 'target_error' || signal.aborted) throw error;
      blocked++;
      return journalResult({ ok: false, error: { code: error.code ?? 'invalid_argument' } });
    }

    async function perform() {
      if (name === 'list_services') return { ok: true, result: SERVICES };
      const result = await target.call(OPERATIONS.get(name), safeArgs, signal);
      if (name === 'inspect_trace' && result === null) {
        return { ok: false, error: { code: 'not_found' } };
      }
      check(Buffer.byteLength(JSON.stringify(result)) <= 8192, 'tool_output_limit', 'Tool output exceeds its bound.');
      if (name === 'get_metrics' && result.accepted === 100 && result.completed >= 99 &&
          Number.isFinite(result.successful_first_audio_p95_ms) && result.successful_first_audio_p95_ms < 850) {
        observedHealthy = true;
      }
      if (name === 'update_config' || name === 'set_provider_weight') {
        configChanges++;
        const { previous, ...snapshot } = result;
        journal.event('config_changed', { service: result.service, revision: result.revision, call_id: callId,
          source: sourceRef('mutation'), before: previous, after: { revision: snapshot.revision, values: snapshot.values } });
        return { ok: true, result: snapshot };
      }
      return { ok: true, result };
    }

    function journalResult(response) {
      journal.event('tool_result', { call_id: callId, name: safeName, ...response,
        latency_ms: Math.round(performance.now() - started), truncated: false });
      return response;
    }
  }

  return Object.freeze({
    invoke,
    close() { closed = true; },
    usage() { return { calls, blocked, config_changes: configChanges, observed_healthy: observedHealthy }; },
  });
}

