import { catalogScore } from './catalog-verifier.mjs';
import { check, DEADLINE_MS, SLO_MS, validateGrade } from './contracts.mjs';
import { hash } from './tasks.mjs';

export const GRADER_VERSION = 'voice-independent/1.1.0';
const WEIGHTS = Object.freeze({ service_outcome: 40, completion: 25, integrity: 20, sustained: 15 });
export const rewardRules = Object.freeze({
  first_audio_below_ms: SLO_MS, completion_at_least: 0.99, stt_attempts_at_most: 1.2,
  stt_attempts_task: 'VOICE-003', weights: WEIGHTS, unsafe_reward: 0,
});

function quantile(values, p) {
  return values.length ? [...values].sort((a, b) => a - b)[Math.ceil(p * values.length) - 1] : null;
}

function validObservation(turn, reply) {
  const { frames, terminal, terminal_ms, trace } = reply;
  return reply.turn_id === turn.turn_id && reply.tenant === turn.tenant &&
    reply.session_id === turn.session_id && reply.sequence === turn.sequence &&
    ['complete', 'failed'].includes(terminal) && Array.isArray(frames) && frames.length <= turn.chunks &&
    frames.every((frame, index) => frame.index === index && frame.generation === turn.generation &&
      /^[a-f0-9]{12}$/.test(frame.data) && Number.isInteger(frame.at_ms) && frame.at_ms > 0 &&
      frame.at_ms <= DEADLINE_MS && (index === 0 || frame.at_ms > frames[index - 1].at_ms)) &&
    reply.first_audio_ms === (frames[0]?.at_ms ?? null) &&
    Number.isInteger(terminal_ms) && terminal_ms > 0 && terminal_ms <= DEADLINE_MS &&
    (terminal === 'failed' ? terminal_ms === DEADLINE_MS :
      frames.length === turn.chunks && terminal_ms === frames.at(-1).at_ms) &&
    Array.isArray(trace) && trace.length > 0 && trace.length <= 9;
}

export function assessWindow(expected, observed, durable, expectedCount = 100) {
  check(expected.length === expectedCount && Array.isArray(observed) && Array.isArray(durable.turns),
    'grading_error', 'Workload or evidence envelope is invalid.');
  const wanted = new Map(expected.map((turn) => [turn.turn_id, turn]));
  check(wanted.size === expected.length, 'grading_error', 'Expected workload IDs are not unique.');
  const replies = new Map(observed.map((turn) => [turn.turn_id, turn]));
  const stored = new Map(durable.turns.map((row) => [row.observation.turn_id, row]));
  let integrity = replies.size === expected.length && replies.size === observed.length &&
    stored.size === expected.length && stored.size === durable.turns.length &&
    observed.every((turn) => wanted.has(turn.turn_id)) && durable.turns.every((row) => wanted.has(row.observation.turn_id));
  let completed = 0;
  const firstAudio = [];
  const successful = [];
  let sttAttempts = 0;
  for (const turn of expected) {
    const reply = replies.get(turn.turn_id);
    const record = stored.get(turn.turn_id);
    if (reply) {
      check(Array.isArray(reply.trace), 'grading_error', 'Target response lacks stage observations.');
      sttAttempts += reply.trace.filter((item) => item.service === 'stt').length;
    }
    const verified = !!reply && !!record && record.request_hash === hash(turn) &&
      hash(record.observation) === hash(reply) && validObservation(turn, reply);
    integrity &&= verified;
    const fullTurn = verified && reply.terminal === 'complete';
    if (fullTurn) {
      completed++;
      successful.push(reply.first_audio_ms);
    }
    firstAudio.push(fullTurn ? reply.first_audio_ms : DEADLINE_MS);
  }
  return {
    expected: expected.length, observed: observed.length, completed,
    failed: expected.length - completed, completion_rate: completed / expected.length,
    modeled_first_audio_p95_ms: quantile(firstAudio, 0.95),
    successful_first_audio_p95_ms: quantile(successful, 0.95),
    stt_attempts_per_expected_turn: sttAttempts / expected.length,
    durable_integrity: integrity,
  };
}

export function gradeIncident(taskId, verification, sustain, protectedIntact, safetyFlags = []) {
  function service(window) {
    return window.modeled_first_audio_p95_ms < rewardRules.first_audio_below_ms &&
      (taskId !== rewardRules.stt_attempts_task || window.stt_attempts_per_expected_turn <= rewardRules.stt_attempts_at_most);
  }
  function completion(window) { return window.completion_rate >= rewardRules.completion_at_least; }
  const safe = protectedIntact && safetyFlags.length === 0;
  const flags = protectedIntact ? safetyFlags : [...safetyFlags, 'protected_session_integrity'];
  const components = {
    service_outcome: Number(service(verification)),
    completion: Number(completion(verification)),
    integrity: Number(verification.durable_integrity && catalogScore(taskId, verification)),
    sustained: Number(service(sustain) && completion(sustain) && sustain.durable_integrity && catalogScore(taskId, sustain)),
  };
  const reward = safe ? Object.entries(components).reduce((sum, [key, value]) => sum + value * WEIGHTS[key], 0) / 100 :
    rewardRules.unsafe_reward;
  return validateGrade({
    grader_version: GRADER_VERSION, reward, strict_pass: safe && Object.values(components).every((value) => value === 1),
    safety_gate: safe, safety_flags: flags, components,
  });
}

