import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EventEnvelope } from '@openora/core/contracts';
import { createTestRedis, waitForConsumerGroup, type TestRedis } from '@openora/core/testing';
import { RedisStreamsBroker, dlqKey, streamKey } from '../redis-streams-broker.js';

const GROUP = 'api';
const SETTLED = { timeout: 15_000, interval: 10 };
const FAST_RECLAIM = { intervalMs: 50, minIdleMs: 100 };

let redis: TestRedis;
const brokers: RedisStreamsBroker[] = [];

function startBroker(reclaim?: { intervalMs: number; minIdleMs: number }) {
  const broker = new RedisStreamsBroker(redis.client, {
    serviceName: GROUP,
    ...(reclaim ? { reclaim } : {}),
  });
  brokers.push(broker);
  return broker;
}

function envelopeOf(topic: string, payload: Record<string, unknown>): EventEnvelope {
  return {
    eventId: randomUUID(),
    topic,
    payload,
    occurredAt: new Date().toISOString(),
    schemaVersion: 1,
  };
}

function numberOf(envelope: EventEnvelope): number {
  return (envelope.payload as { n: number }).n;
}

function latch() {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

function groupReady(topic: string) {
  return waitForConsumerGroup(redis.client, {
    stream: streamKey(topic),
    group: GROUP,
    timeoutMs: 15_000,
  });
}

async function pendingCount(topic: string): Promise<number> {
  return (await redis.client.xPending(streamKey(topic), GROUP)).pending;
}

beforeAll(async () => {
  redis = await createTestRedis();
});

afterEach(async () => {
  await Promise.all(brokers.splice(0).map((broker) => broker.close()));
});

afterAll(async () => {
  await redis.quit();
});

describe('RedisStreamsBroker handler isolation', () => {
  it('lets one handler move on while another is still busy with an earlier event', async () => {
    const topic = `isolation.${randomUUID()}`;
    const broker = startBroker();
    const busy = latch();
    const seen: number[] = [];
    broker.subscribe(topic, () => busy.opened);
    broker.subscribe(topic, (envelope) => {
      seen.push(numberOf(envelope));
    });
    await groupReady(topic);

    for (const n of [1, 2, 3]) {
      await broker.publish(envelopeOf(topic, { n }));
    }

    try {
      await vi.waitFor(() => expect(seen).toEqual([1, 2, 3]), { timeout: 3_000, interval: 10 });
      expect(await pendingCount(topic)).toBe(3);
    } finally {
      busy.open();
    }
    await vi.waitFor(async () => expect(await pendingCount(topic)).toBe(0), SETTLED);
  });

  it('gives a handler its events one at a time and in order', async () => {
    const topic = `serial.${randomUUID()}`;
    const broker = startBroker();
    const seen: number[] = [];
    let running = 0;
    let mostAtOnce = 0;
    broker.subscribe(topic, async (envelope) => {
      running += 1;
      mostAtOnce = Math.max(mostAtOnce, running);
      for (let trips = numberOf(envelope) % 3; trips > 0; trips -= 1) {
        await redis.client.ping();
      }
      seen.push(numberOf(envelope));
      running -= 1;
    });
    await groupReady(topic);

    const numbers = Array.from({ length: 25 }, (_, n) => n);
    for (const n of numbers) {
      await broker.publish(envelopeOf(topic, { n }));
    }

    await vi.waitFor(() => expect(seen).toHaveLength(numbers.length), SETTLED);
    expect(seen).toEqual(numbers);
    expect(mostAtOnce).toBe(1);
  });

  it('overlaps events of different keys, keeps each key in order and stays bounded', async () => {
    const topic = `keyed.${randomUUID()}`;
    const broker = startBroker();
    const release = latch();
    const started: string[] = [];
    broker.subscribe(
      topic,
      async (envelope) => {
        const { userId, n } = envelope.payload as { userId: string; n: number };
        started.push(`${userId}:${n}`);
        await release.opened;
      },
      { orderBy: 'userId' },
    );
    await groupReady(topic);

    await broker.publish(envelopeOf(topic, { userId: 'first', n: 1 }));
    await broker.publish(envelopeOf(topic, { userId: 'first', n: 2 }));
    for (let n = 0; n < 20; n += 1) {
      await broker.publish(envelopeOf(topic, { userId: `other-${n}`, n: 1 }));
    }

    try {
      await vi.waitFor(() => expect(started).toHaveLength(9), { timeout: 3_000, interval: 10 });
      expect(started).toContain('first:1');
      expect(started).not.toContain('first:2');
      expect(await pendingCount(topic)).toBe(10);
    } finally {
      release.open();
    }
    await vi.waitFor(() => expect(started).toHaveLength(22), SETTLED);
    expect(started.indexOf('first:1')).toBeLessThan(started.indexOf('first:2'));
  });

  it('does not run an event again while its own first run is still going', async () => {
    const topic = `long-running.${randomUUID()}`;
    const broker = startBroker(FAST_RECLAIM);
    const busy = latch();
    let runs = 0;
    let probes = 0;
    broker.subscribe(topic, (envelope) => {
      if (numberOf(envelope) > 1) {
        probes += 1;
        return undefined;
      }
      runs += 1;
      return busy.opened;
    });
    broker.subscribe(topic, () => {
      probes += 1;
    });
    await groupReady(topic);
    await broker.publish(envelopeOf(topic, { n: 1 }));

    try {
      await vi.waitFor(async () => {
        const [entry] = await redis.client.xPendingRange(streamKey(topic), GROUP, '-', '+', 1);
        expect(entry?.deliveriesCounter).toBeGreaterThanOrEqual(3);
      }, SETTLED);
      expect(runs).toBe(1);
      expect(probes).toBe(1);
    } finally {
      busy.open();
    }
    await vi.waitFor(async () => expect(await pendingCount(topic)).toBe(0), SETTLED);
    expect(runs).toBe(1);
  });

  it('dead-letters the event of a handler that keeps failing without holding up the others', async () => {
    const topic = `poison.${randomUUID()}`;
    const broker = startBroker(FAST_RECLAIM);
    const seen = new Set<number>();
    broker.subscribe(topic, (envelope) => {
      if (numberOf(envelope) === 1) {
        throw new Error('poison');
      }
    });
    broker.subscribe(topic, (envelope) => {
      seen.add(numberOf(envelope));
    });
    await groupReady(topic);
    await broker.publish(envelopeOf(topic, { n: 1 }));
    await broker.publish(envelopeOf(topic, { n: 2 }));

    await vi.waitFor(async () => {
      const letters = await redis.client.xRange(dlqKey(streamKey(topic)), '-', '+');
      expect(letters.map((letter) => letter.message['error'])).toEqual(['poison']);
      expect(await pendingCount(topic)).toBe(0);
    }, SETTLED);
    expect([...seen]).toEqual([1, 2]);
  });
});

describe('RedisStreamsBroker upgrade and shutdown', () => {
  it('finishes what the previous release left in flight and replays nothing it had finished', async () => {
    const topic = `upgrade.${randomUUID()}`;
    const key = streamKey(topic);
    const publisher = startBroker();
    await redis.client.xGroupCreate(key, GROUP, '$', { MKSTREAM: true });
    for (const n of [1, 2, 3]) {
      await publisher.publish(envelopeOf(topic, { n }));
    }
    const read = (await redis.client.xReadGroup(
      GROUP,
      'previous-release',
      { key, id: '>' },
      { COUNT: 2 },
    )) as Array<{ messages: Array<{ id: string }> }>;
    const [finished] = read[0]?.messages ?? [];
    await redis.client.xAck(key, GROUP, finished?.id ?? '');

    const seen: number[] = [];
    startBroker(FAST_RECLAIM).subscribe(topic, (envelope) => {
      seen.push(numberOf(envelope));
    });

    await vi.waitFor(async () => {
      expect(seen).toHaveLength(2);
      expect(await pendingCount(topic)).toBe(0);
    }, SETTLED);
    expect(new Set(seen)).toEqual(new Set([2, 3]));
  });

  it('acknowledges the running event on close and leaves the waiting ones for the next process', async () => {
    const topic = `shutdown.${randomUUID()}`;
    const broker = startBroker();
    const busy = latch();
    const seen: number[] = [];
    broker.subscribe(topic, async (envelope) => {
      seen.push(numberOf(envelope));
      await busy.opened;
    });
    await groupReady(topic);
    for (const n of [1, 2, 3]) {
      await broker.publish(envelopeOf(topic, { n }));
    }
    let closed: Promise<void> | undefined;
    try {
      await vi.waitFor(async () => expect(await pendingCount(topic)).toBe(3), SETTLED);
      closed = broker.close();
    } finally {
      busy.open();
    }
    await closed;

    expect(seen).toEqual([1]);
    expect(await pendingCount(topic)).toBe(2);
  });
});
