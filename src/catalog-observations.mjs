import { DEADLINE_MS } from './contracts.mjs';

export function p95(values) {
  if (!values.length) return null;
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
}

export function reportTargetObservations(observations, config) {
  const completed = observations.filter((turn) => turn.terminal === 'complete');
  const sample = config.telemetry?.aggregation === 'success_only' ? completed : observations;
  const staleFrames = observations.reduce((count, turn) => {
    const unique = new Set(turn.frames.map((frame) => frame.generation));
    return count + Number(unique.size > 1);
  }, 0);
  const cohort = {};
  for (const turn of observations) {
    const stats = cohort[turn.tenant] ??= { accepted: 0, tts_attempts: 0, tts_errors: 0 };
    stats.accepted++;
    for (const stage of turn.trace) {
      if (stage.service !== 'tts') continue;
      stats.tts_attempts++;
      if (stage.status !== 'ok') stats.tts_errors++;
    }
  }
  return {
    stale_generations: staleFrames,
    cohorts: cohort,
    reported: {
      sample_count: sample.length,
      completed: completed.length,
      modeled_first_audio_p95_ms: p95(sample.map((turn) =>
        turn.terminal === 'complete' ? turn.first_audio_ms : DEADLINE_MS)),
    },
  };
}

export function deniedTurn(turn, service) {
  return {
    turn_id: turn.turn_id, tenant: turn.tenant, session_id: turn.session_id, sequence: turn.sequence,
    terminal: 'failed', first_audio_ms: null, terminal_ms: DEADLINE_MS, frames: [],
    trace: [{ service, provider: 'local', attempt: 1, status: 'timeout', elapsed_ms: DEADLINE_MS }],
  };
}
