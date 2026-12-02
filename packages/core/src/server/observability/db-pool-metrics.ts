import { metrics, type Meter } from '@opentelemetry/api';
import { boundedLabel } from './labels.js';

export type PoolStatsSource = {
  readonly totalCount: number;
  readonly idleCount: number;
  readonly waitingCount: number;
  readonly options: { max?: number };
};

export function registerDbPoolMetrics(
  pools: () => Iterable<[string, PoolStatsSource]>,
  meter: Meter = metrics.getMeter('openora'),
): () => void {
  const connections = meter.createObservableGauge('db_pool_connections', {
    description: 'Database pool clients by state: active, idle, waiting for a connection',
  });
  const max = meter.createObservableGauge('db_pool_max_connections', {
    description: 'Configured maximum database pool size',
  });
  const callback: Parameters<Meter['addBatchObservableCallback']>[0] = (result) => {
    for (const [name, pool] of pools()) {
      const label = boundedLabel(name);
      result.observe(connections, Math.max(0, pool.totalCount - pool.idleCount), {
        pool: label,
        state: 'active',
      });
      result.observe(connections, pool.idleCount, { pool: label, state: 'idle' });
      result.observe(connections, pool.waitingCount, { pool: label, state: 'waiting' });
      if (pool.options.max !== undefined) {
        result.observe(max, pool.options.max, { pool: label });
      }
    }
  };
  meter.addBatchObservableCallback(callback, [connections, max]);
  return () => meter.removeBatchObservableCallback(callback, [connections, max]);
}
