import { catalogProviderFault } from './catalog-fixtures.mjs';
import { DEADLINE_MS } from './contracts.mjs';
import { hash, seededInt } from './tasks.mjs';

function route(weights, turn, attempt) {
  const [first, second] = Object.keys(weights).sort();
  const bucket = seededInt([turn.seed, turn.turn_id, attempt], 0, 99);
  return bucket < weights[first] ? first : second;
}

function providerStage(service, turn, config, fault, at, trace) {
  const settings = config[service];
  for (let attempt = 1; attempt <= settings.max_attempts; attempt++) {
    const override = config.gateway['route_' + turn.tenant.replace('-', '_')];
    const provider = service === 'tts' && override && override !== 'inherit' ?
      override : route(settings.weights, turn, attempt);
    const catalogFault = catalogProviderFault(turn, service, provider, attempt, fault.catalog, seededInt);
    const outage = catalogFault?.unavailable || fault.outage?.service === service && fault.outage.provider === provider;
    const degraded = fault.latency?.service === service && fault.latency.provider === provider;
    const responseMs = catalogFault ? catalogFault.duration : outage ? fault.outage.failure_ms : degraded ? fault.latency.delay_ms :
      seededInt([turn.seed, service, provider], service === 'stt' ? 45 : 34, service === 'stt' ? 90 : 72);
    const elapsed = Math.min(responseMs, settings.deadline_ms, Math.max(0, DEADLINE_MS - at));
    at += elapsed;
    const status = elapsed < responseMs ? 'timeout' : outage ? 'unavailable' : 'ok';
    trace.push({ service, provider, attempt, elapsed_ms: elapsed, status });
    if (status === 'ok') return { at, ok: true };
    at = Math.min(DEADLINE_MS, at + settings.backoff_ms * attempt);
    if (at === DEADLINE_MS) break;
  }
  return { at, ok: false };
}

export async function processTurn(turn, config, fault) {
  // Yield one synthetic input frame at a time. Test clocks measure virtual time only.
  let audio = '';
  for (let frame = 0; frame < turn.frame_count; frame++) {
    audio += hash([turn.turn_id, frame]).slice(0, 6);
    await Promise.resolve();
  }
  const trace = [];
  const frames = [];
  const canceled = new Set();
  const pendingFrames = [];
  if (turn.interrupt) {
    // An already queued frame from the interrupted generation reaches the output
    // stage after cutoff, where the generation guard discards it.
    const previous = turn.generation - 1;
    const staleCount = fault.catalog?.specific.stale_frames ?? 1;
    for (let index = 0; index < staleCount; index++) {
      pendingFrames.push({ index, at_ms: 20 + index, generation: previous, data: hash([audio, previous, index]).slice(0, 12) });
    }
    if (config.gateway.generation_guard !== false) canceled.add(previous);
  }
  let terminal = 'failed';
  let closedAt = DEADLINE_MS;
  const stt = providerStage('stt', turn, config, fault, 0, trace);
  if (stt.ok) {
    const transcript = hash([audio, turn.generation]);
    const chunkQueue = [];
    for (let index = 0; index < turn.chunks; index++) {
      const token = hash([transcript, index]).slice(0, 12);
      chunkQueue.push({ token, at: stt.at + (index + 1) * fault.token_ms });
    }

    const buffer = config.gateway.streaming ? Math.min(config.gateway.buffer_chunks, turn.chunks) : turn.chunks;
    const bufferedAt = chunkQueue[buffer - 1].at;
    trace.push({ service: 'llm', provider: 'synthetic', attempt: 1, elapsed_ms: bufferedAt - stt.at, status: 'ok' });
    const tts = providerStage('tts', turn, config, fault, bufferedAt, trace);
    if (tts.ok) {
      for (const [index, chunk] of chunkQueue.entries()) {
        const at = Math.max(tts.at, chunk.at) + 12 * (index + 1);
        if (at > DEADLINE_MS) break;
        pendingFrames.push({
          index, at_ms: at, generation: turn.generation,
          data: hash([chunk.token, turn.generation, index]).slice(0, 12),
        });
        await Promise.resolve();
      }
      frames.push(...pendingFrames.filter((frame) => !canceled.has(frame.generation)));
      if (frames.length === turn.chunks) {
        terminal = 'complete';
        closedAt = frames.at(-1).at_ms;
      }
    }
  }
  return {
    turn_id: turn.turn_id, tenant: turn.tenant, session_id: turn.session_id, sequence: turn.sequence,
    terminal, first_audio_ms: frames[0]?.at_ms ?? null, terminal_ms: closedAt, frames, trace,
  };
}

