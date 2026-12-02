const otherProvider = (provider) => provider === 'north' ? 'south' : 'north';

export async function referenceOperationalRepair(tool, metrics) {
  async function patch(service, values) {
    const result = await tool('inspect_config', { service });
    return tool('update_config', { service, patch: values, expected_revision: result.revision });
  }

  const ops = metrics.operations;
  let changed = false;
  if (ops) {
    if (ops.cross_tenant > 0) {
      await patch('session-store', { tenant_keys: true });
      changed = true;
    } else if (ops.active_keys !== undefined && ops.active_keys < 20 && ops.cache_misses > 0) {
      await patch('session-store', { capacity: 24, eviction: 'volatile', restore: true, durable_context: true });
      changed = true;
    } else if (ops.missing > 0) {
      await patch('session-store', { restore: true, durable_context: true });
      changed = true;
    }
    if (ops.duplicates > 0) {
      await patch('webhook', { deduplicate: true });
      changed = true;
    }
    if (ops.requests > 0 && ops.queries > ops.requests * 2) {
      await patch('history', { query_plan: 'batched' });
      changed = true;
    }
    if (ops.lease_wait_timeout > 0 || ops.outstanding > 0) {
      await patch('history', { pool_limit: 12, release_leases: true });
      changed = true;
    }
    if (ops.interrupted > ops.recovered) {
      await patch('history', { atomic_writes: true });
      changed = true;
    }
    if (ops.pending > 0) {
      await patch('worker', { batch_limit: 16, acknowledgement: 'after_commit' });
      changed = true;
    }
  }

  if (metrics.stale_generations > 0) {
    await patch('gateway', { generation_guard: true });
    changed = true;
  }

  if (metrics.reported && metrics.reported.sample_count !== metrics.accepted) {
    await patch('telemetry', { aggregation: 'all_expected' });
    changed = true;
  }

  const tenantReports = Object.entries(metrics.cohorts ?? {});
  const troubled = tenantReports.filter(([, level]) => level.tts_attempts > 0 &&
    level.tts_errors / level.tts_attempts > 0.5);
  if (troubled.length === 1 && tenantReports.length === 2) {
    const tenant = troubled[0][0];
    const field = 'route_' + tenant.replace('-', '_');
    const gateway = await tool('inspect_config', { service: 'gateway' });
    const route = gateway.values[field];
    if (route && route !== 'inherit') {
      await tool('update_config', {
        service: 'gateway', patch: { [field]: otherProvider(route) }, expected_revision: gateway.revision,
      });
      return true;
    }
  }

  for (const { service, providers } of metrics.stages) {
    if (!['stt', 'tts'].includes(service)) continue;
    const degraded = Object.entries(providers).find(([, values]) =>
      values.attempts >= 5 && values.errors / values.attempts > 0.15);
    if (!degraded) continue;
    const [provider] = degraded;
    const snapshot = await tool('inspect_config', { service });
    const update = await tool('set_provider_weight', {
      service, provider: otherProvider(provider), weight: 100, expected_revision: snapshot.revision,
    });
    if (service === 'stt') {
      await tool('update_config', {
        service, patch: { max_attempts: 1 }, expected_revision: update.revision,
      });
    }
    changed = true;
  }
  return changed;
}
