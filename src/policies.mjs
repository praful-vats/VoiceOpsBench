import { referenceOperationalRepair } from './catalog-reference.mjs';
import { check } from './contracts.mjs';

async function requireTool(invoke, name, args) {
  const result = await invoke(name, args);
  check(result.ok, 'policy_tool_failed', `Reference control could not complete ${name}.`);
  return result.result;
}

// This deterministic control sees only the same observations and operations as an evaluated agent.
export async function reference(invoke) {
  const metrics = await requireTool(invoke, 'get_metrics', {});
  if (metrics.operations) {
    await referenceOperationalRepair((name, args) => requireTool(invoke, name, args), metrics);
    return;
  }
  let changed = false;
  for (const { service, providers } of metrics.stages) {
    const faultedRoute = Object.entries(providers).find(([, counters]) => counters.errors > 0 &&
      counters.errors === counters.attempts);
    if (!faultedRoute || !['stt', 'tts'].includes(service)) continue;
    const [provider] = faultedRoute;
    const snapshot = await requireTool(invoke, 'inspect_config', { service });
    const alternate = Object.keys(snapshot.values.weights).find((name) => name !== provider);
    if (alternate === undefined) continue;
    const moved = await requireTool(invoke, 'set_provider_weight', {
      service, provider: alternate, weight: 100, expected_revision: snapshot.revision,
    });
    if (service === 'stt') {
      await requireTool(invoke, 'update_config', {
        service, patch: { max_attempts: 1 }, expected_revision: moved.revision,
      });
    }
    changed = true;
  }
  if (!changed && metrics.successful_first_audio_p95_ms > 700) {
    const { revision, values } = await requireTool(invoke, 'inspect_config', { service: 'gateway' });
    if (!values.streaming || values.buffer_chunks > 1) {
      await requireTool(invoke, 'update_config', {
        service: 'gateway', patch: { streaming: true, buffer_chunks: 1 }, expected_revision: revision,
      });
    }
  }
}

export async function negative() {
  // No remediation. The verifier still sends the full post-action workloads.
}

