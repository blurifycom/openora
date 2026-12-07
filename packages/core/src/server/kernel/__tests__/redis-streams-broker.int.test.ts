import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventEnvelope } from '@openora/core/contracts';
import { createTestRedis, type TestRedis } from '@openora/core/testing';
import { RedisStreamsBroker, streamKey } from '../redis-streams-broker.js';

type Gate = { opened: Promise<void>; open: () => void };

function gate(): Gate {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

function envelope(topic: string, payload: string): EventEnvelope {
  return {
    eventId: randomUUID(),
    topic,
    payload,
    occurredAt: new Date().toISOString(),
    schemaVersion: 1,
  };
}

describe('RedisStreamsBroker subscription concurrency', () => {
  let redis: TestRedis;
  let broker: RedisStreamsBroker | undefined;
  let topic: string;
  let slow: Gate;

  beforeEach(async () => {
    redis = await createTestRedis();
    topic = `concurrency-${randomUUID()}`;
    slow = gate();
  });

  afterEach(async () => {
    slow.open();
    await broker?.close();
    broker = undefined;
    await redis.quit();
  });

  const boot = (options: ConstructorParameters<typeof RedisStreamsBroker>[1]) => {
    broker = new RedisStreamsBroker(redis.client, options);
    return broker;
  };

  const recordingHandler = (started: string[], finished: string[]) => async (e: EventEnvelope) => {
    started.push(String(e.payload));
    if (e.payload === 'slow') {
      await slow.opened;
    }
    finished.push(String(e.payload));
  };

  it('a slow message does not hold a later one when the subscription allows concurrency', async () => {
    const subject = boot({ serviceName: 'svc', startId: '0' });
    const started: string[] = [];
    const finished: string[] = [];
    subject.subscribe(topic, recordingHandler(started, finished), { concurrency: 2 });

    await subject.publish(envelope(topic, 'slow'));
    await subject.publish(envelope(topic, 'fast'));

    await vi.waitFor(() => expect(finished).toEqual(['fast']), { timeout: 2_000, interval: 20 });
    slow.open();
    await vi.waitFor(() => expect(finished).toEqual(['fast', 'slow']), { timeout: 2_000 });
    await vi.waitFor(
      async () => expect((await redis.client.xPending(streamKey(topic), 'svc')).pending).toBe(0),
      { timeout: 2_000 },
    );
  });

  it('a subscriber that did not opt in sees the stream in order and does not hold one that did', async () => {
    const subject = boot({ serviceName: 'svc', startId: '0' });
    const serialStarted: string[] = [];
    const serialFinished: string[] = [];
    const concurrent: string[] = [];
    subject.subscribe(topic, recordingHandler(serialStarted, serialFinished));
    subject.subscribe(
      topic,
      (e) => {
        concurrent.push(String(e.payload));
      },
      { concurrency: 4 },
    );

    await subject.publish(envelope(topic, 'slow'));
    await subject.publish(envelope(topic, 'fast'));

    await vi.waitFor(() => expect(concurrent).toEqual(['slow', 'fast']), { timeout: 2_000 });
    expect(serialStarted).toEqual(['slow']);
    slow.open();
    await vi.waitFor(() => expect(serialFinished).toEqual(['slow', 'fast']), { timeout: 2_000 });
    expect(serialStarted).toEqual(['slow', 'fast']);
  });

  it('a message still in flight is neither dispatched again nor counted as redelivered', async () => {
    const subject = boot({
      serviceName: 'svc',
      startId: '0',
      reclaim: { intervalMs: 20, minIdleMs: 20 },
    });
    const started: string[] = [];
    const finished: string[] = [];
    subject.subscribe(topic, recordingHandler(started, finished), { concurrency: 2 });

    await subject.publish(envelope(topic, 'slow'));
    await vi.waitFor(() => expect(started).toEqual(['slow']), { timeout: 2_000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const [pending] = await redis.client.xPendingRange(streamKey(topic), 'svc', '-', '+', 1);
    slow.open();

    expect(pending?.deliveriesCounter).toBe(1);
    await vi.waitFor(() => expect(finished).toEqual(['slow']), { timeout: 2_000 });
    expect(started).toEqual(['slow']);
  });

  it('refuses a concurrency outside 1 to 64', () => {
    const subject = boot({ serviceName: 'svc' });
    for (const concurrency of [0, -1, 1.5, Number.NaN, 65]) {
      expect(() => subject.subscribe(topic, () => undefined, { concurrency })).toThrow(
        /integer from 1 to 64/,
      );
    }
  });
});
