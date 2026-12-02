import { AggregationTemporality } from '@opentelemetry/sdk-metrics';
import { afterEach, describe, expect, it } from 'vitest';
import { registerDbPoolMetrics } from '../db-pool-metrics.js';
import { createHarness, type Harness } from './helpers.js';

let harness: Harness;

afterEach(async () => {
  await harness.runtime.shutdown();
});

describe('db pool metrics', () => {
  it('observes active, idle and waiting clients per pool and stops after unregister', async () => {
    harness = createHarness(AggregationTemporality.DELTA);
    const unregister = registerDbPoolMetrics(
      () => [['main', { totalCount: 7, idleCount: 2, waitingCount: 3, options: { max: 10 } }]],
      harness.meter,
    );
    const states = Object.fromEntries(
      (await harness.collect('db_pool_connections')).map((p) => [p.attributes['state'], p.value]),
    );
    expect(states).toEqual({ active: 5, idle: 2, waiting: 3 });
    const [max] = await harness.collect('db_pool_max_connections');
    expect(max?.value).toBe(10);
    unregister();
    expect(await harness.collect('db_pool_connections')).toEqual([]);
  });
});
