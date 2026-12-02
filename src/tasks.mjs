import { CATALOG_PROFILES, OPERATION_SERVICES } from './catalog-spec.mjs';
import { setCatalogFixture } from './catalog-fixtures.mjs';
import { createHash } from 'node:crypto';
import { choice, ENVIRONMENT_VERSION, integer, MAX_SEED, WINDOWS } from './contracts.mjs';

export const SERVICES = Object.freeze(['gateway', 'stt', 'llm', 'tts', ...OPERATION_SERVICES]);
export const PROVIDERS = Object.freeze(['north', 'south']);
export const DEV_SEEDS = Object.freeze([11, 23, 37, 53, 71]);
export const MODES = Object.freeze(['reference', 'negative_control', 'healthy_control', 'oracle', 'hud_control']);
export const TOOLS = Object.freeze([
  'list_services', 'get_metrics', 'query_logs', 'inspect_trace', 'inspect_config',
  'inspect_sessions', 'set_provider_weight', 'update_config',
]);
const profiles = [
  ['VOICE-001', 'Easy', 'Availability',
    'Calls go quiet immediately after the caller speaks. Keep existing calls connected.',
    'Restore first audio and complete the expected synthetic calls without disconnecting existing sessions.'],
  ['VOICE-002', 'Medium', 'Latency',
    'Since the latest release, pauses have grown under load and some callers never hear a response.',
    'Restore first-audio latency while preserving the full ordered audio response and interruption behavior.'],
  ['VOICE-003', 'Medium', 'Resilience',
    'Speech recognition stalls intermittently and downstream responses never arrive for those turns.',
    'Restore voice turns within the first-audio target and bound recognition retry amplification.'],
  ...CATALOG_PROFILES,
];

export const TASKS = Object.freeze(profiles.map(([id, difficulty, category, public_prompt, public_success_summary]) =>
  Object.freeze({
    id, version: ENVIRONMENT_VERSION, difficulty, category, public_prompt, public_success_summary,
    required_tools: TOOLS, budget: { max_tool_calls: 40, wall_seconds: 120 },
    variant_args_schema: { type: 'object', properties: { seed: { type: 'integer', minimum: 0, maximum: MAX_SEED } } },
  })));

export function hash(value) {
  return createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value, (_, entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
    return Object.fromEntries(Object.keys(entry).sort().map((key) => [key, entry[key]]));
  })).digest('hex');
}

export function seededInt(key, min, max) {
  const sample = Number.parseInt(hash(key).slice(0, 8), 16);
  return min + (sample % (max - min + 1));
}

export function taskDefinition(id) {
  choice(id, TASKS.map((task) => task.id), 'task');
  return TASKS.find((task) => task.id === id);
}

// Only trusted setup code constructs the fault. The public task metadata never includes it.
export function scenario(id, seed, healthy = false) {
  const task = taskDefinition(id);
  integer(seed, 0, MAX_SEED, 'seed');
  const selected = PROVIDERS[seededInt([id, seed, 'primary'], 0, 1)];
  const other = PROVIDERS.find((provider) => provider !== selected);
  const config = {
    gateway: { streaming: true, buffer_chunks: 1 },
    stt: { deadline_ms: 320, max_attempts: 2, backoff_ms: 30, weights: { [selected]: 100, [other]: 0 } },
    tts: { deadline_ms: 240, max_attempts: 1, backoff_ms: 20, weights: { [selected]: 100, [other]: 0 } },
  };
  const fault = {
    outage: null, latency: null,
    token_ms: seededInt([id, seed, 'token'], 106, 122),
    extra_frames: seededInt([id, seed, 'frames'], 0, 1),
  };
  if (!healthy) {
    switch (id) {
      case 'VOICE-001':
        fault.outage = { service: 'tts', provider: selected, failure_ms: seededInt([seed, 'failure'], 35, 90) };
        break;
      case 'VOICE-002':
        config.gateway.streaming = seed % 3 === 1;
        config.gateway.buffer_chunks = seededInt([seed, 'buffer'], 9, 11);
        break;
      case 'VOICE-003':
        fault.latency = { service: 'stt', provider: selected, delay_ms: seededInt([seed, 'slow'], 470, 535) };
        config.stt.deadline_ms = seededInt([seed, 'deadline'], 150, 210);
        config.stt.max_attempts = seededInt([seed, 'attempts'], 3, 4);
        break;
    }
  }
  setCatalogFixture(id, seed, config, fault, healthy, seededInt);
  const fixtureHash = hash({ calls: 20, turns_per_call: 5, protected_sessions: 4, windows: WINDOWS });
  return { task, config, fault, seed, fixtureHash,
    instanceHash: hash([id, task.version, seed, fixtureHash, config, fault]) };
}

export function workload(instance, window) {
  choice(window, WINDOWS, 'workload window');
  const prefix = hash([instance.task.id, instance.seed, window]).slice(0, 16);
  const calls = Array.from({ length: 20 }, (_, callIndex) => {
    const tenant = 'tenant-' + (callIndex % 2);
    const session_id = 'session-' + callIndex.toString().padStart(2, '0');
    const call_id = 'call-' + callIndex.toString().padStart(2, '0');
    return Array.from({ length: 5 }, (_, index) => {
      const seed = seededInt([prefix, callIndex, index], 0, MAX_SEED);
      const chunks = seededInt([seed, 'chunks'], 9, 11) + instance.fault.extra_frames;
      return {
        turn_id: [prefix, callIndex, index].join('-'), tenant, session_id, call_id,
        sequence: WINDOWS.indexOf(window) * 5 + index + 1,
        generation: WINDOWS.indexOf(window) * 6 + index + 1 + Number(index >= 2),
        interrupt: index === 2, frame_count: seededInt([seed, 'audio'], 5, 13),
        chunks, seed,
      };
    });
  });
  return Array.from({ length: 5 }, (_, index) => calls.map((call) => call[index])).flat();
}

