import type { Meter } from '@opentelemetry/api';
import { boundedLabel } from './labels.js';
import { bindToMeter, globalMeter, type MeterResolver } from './meter-binding.js';

export type PoolStatsSource = {
  readonly totalCount: number;
  readonly idleCount: number;
  readonly waitingCount: number;
  readonly options: { max?: number };
};

export function registerDbPoolMetrics(
  pools: () => Iterable<[string, PoolStatsSource]>,
  resolveMeter: MeterResolver = globalMeter,
): () => void {
  const binding = bindToMeter(resolveMeter, (meter: Meter) => {
    const connections = meter.createObservableGauge('db_pool_connections', {
      description: 'Database pool connections by state',
      unit: '{connection}',
    });
    const pending = meter.createObservableGauge('db_pool_pending_requests', {
      description: 'Queries waiting for a free database pool connection',
      unit: '{request}',
    });
    const max = meter.createObservableGauge('db_pool_max_connections', {
      description: 'Configured maximum database pool size',
      unit: '{connection}',
    });
    const callback: Parameters<Meter['addBatchObservableCallback']>[0] = (result) => {
      for (const [name, pool] of pools()) {
        const label = boundedLabel(name);
        result.observe(connections, Math.max(0, pool.totalCount - pool.idleCount), {
          pool: label,
          state: 'active',
        });
        result.observe(connections, pool.idleCount, { pool: label, state: 'idle' });
        result.observe(pending, pool.waitingCount, { pool: label });
        if (pool.options.max !== undefined) {
          result.observe(max, pool.options.max, { pool: label });
        }
      }
    };
    meter.addBatchObservableCallback(callback, [connections, pending, max]);
    return {
      instruments: undefined,
      release: () => meter.removeBatchObservableCallback(callback, [connections, pending, max]),
    };
  });
  return () => binding.release();
}
