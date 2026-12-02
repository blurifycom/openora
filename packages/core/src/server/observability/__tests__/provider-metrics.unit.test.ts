import { AggregationTemporality } from '@opentelemetry/sdk-metrics';
import { afterEach, describe, expect, it } from 'vitest';
import { createProviderMetrics } from '../provider-metrics.js';
import { createHarness, type Harness } from './helpers.js';

let harness: Harness;

afterEach(async () => {
  await harness.runtime.shutdown();
});

function setup(temporality = AggregationTemporality.CUMULATIVE) {
  harness = createHarness(temporality);
  return createProviderMetrics(() => harness.meter);
}

describe('provider metrics', () => {
  it('counts a tracked call as success and times it', async () => {
    const provider = setup();
    const result = await provider.trackRequest(
      { provider: 'psp', operation: 'create_deposit' },
      async () => 42,
    );
    expect(result).toBe(42);
    const [point] = await harness.collect('provider_requests_total');
    expect(point?.attributes).toEqual({
      provider: 'psp',
      operation: 'create_deposit',
      outcome: 'success',
    });
    expect(point?.value).toBe(1);
    const [histogram] = await harness.collect('provider_request_duration_seconds');
    expect(histogram?.attributes).toEqual(point?.attributes);
  });

  it('counts a thrown call as failure and rethrows it', async () => {
    const provider = setup();
    await expect(
      provider.trackRequest({ provider: 'psp', operation: 'payout' }, async () => {
        throw new Error('down');
      }),
    ).rejects.toThrow('down');
    const [point] = await harness.collect('provider_requests_total');
    expect(point?.attributes['outcome']).toBe('failure');
  });

  it('classifies a timeout apart from a failure', async () => {
    const provider = setup();
    await provider
      .trackRequest({ provider: 'psp', operation: 'payout' }, async () => {
        throw new DOMException('slow', 'TimeoutError');
      })
      .catch(() => undefined);
    const [point] = await harness.collect('provider_requests_total');
    expect(point?.attributes['outcome']).toBe('timeout');
  });

  it('lets the caller map a returned response to an outcome', async () => {
    const provider = setup();
    await provider.trackRequest(
      { provider: 'kyc', operation: 'verify' },
      async () => ({ status: 503 }),
      { outcomeOf: (res) => (res.status >= 500 ? 'failure' : 'success') },
    );
    const [point] = await harness.collect('provider_requests_total');
    expect(point?.attributes['outcome']).toBe('failure');
  });

  it('counts callbacks by provider, type and outcome', async () => {
    const provider = setup();
    provider.recordCallback({ provider: 'psp', type: 'deposit_confirmed' }, 'accepted');
    provider.recordCallback({ provider: 'psp', type: 'deposit_confirmed' }, 'accepted');
    provider.recordCallback({ provider: 'psp', type: 'deposit_confirmed' }, 'rejected');
    const points = await harness.collect('provider_callbacks_total');
    const byOutcome = Object.fromEntries(points.map((p) => [p.attributes['outcome'], p.value]));
    expect(byOutcome).toEqual({ accepted: 2, rejected: 1 });
  });

  it('keeps label cardinality bounded when a caller passes an id', async () => {
    const provider = setup();
    provider.recordCallback(
      { provider: 'psp', type: '3f2b1c9e-7a44-4d0e-9a51-0d6f6a1b2c3d' },
      'accepted',
    );
    const [point] = await harness.collect('provider_callbacks_total');
    expect(point?.attributes['type']).toBe('other');
  });

  it('observes pending items and the oldest age per provider until unregistered', async () => {
    const provider = setup(AggregationTemporality.DELTA);
    const unregister = provider.registerPendingItems({
      provider: 'custody',
      kind: 'withdrawal',
      read: async () => ({ count: 3, oldestAgeSeconds: 120 }),
    });
    const [count] = await harness.collect('provider_pending_items');
    const [age] = await harness.collect('provider_pending_oldest_age_seconds');
    expect(count?.attributes).toEqual({ provider: 'custody', kind: 'withdrawal' });
    expect(count?.value).toBe(3);
    expect(age?.value).toBe(120);
    unregister();
    expect(await harness.collect('provider_pending_items')).toEqual([]);
  });

  it('skips a pending source whose read fails instead of throwing', async () => {
    const provider = setup();
    provider.registerPendingItems({
      provider: 'custody',
      kind: 'deposit',
      read: async () => {
        throw new Error('db down');
      },
    });
    expect(await harness.collect('provider_pending_items')).toEqual([]);
  });

  it('returns the call result when outcomeOf throws, so a completed call is never retried', async () => {
    const provider = setup();
    await expect(
      provider.trackRequest({ provider: 'psp', operation: 'payout' }, async () => 'sent', {
        outcomeOf: () => {
          throw new Error('mapper bug');
        },
      }),
    ).resolves.toBe('sent');
  });

  it('rethrows the call error when classifyError throws', async () => {
    const provider = setup();
    const callError = new Error('down');
    await expect(
      provider.trackRequest(
        { provider: 'psp', operation: 'payout' },
        async () => {
          throw callError;
        },
        {
          classifyError: () => {
            throw new Error('classifier bug');
          },
        },
      ),
    ).rejects.toBe(callError);
  });
});
