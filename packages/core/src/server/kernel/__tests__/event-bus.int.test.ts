import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import type { EventEnvelope } from '@openora/core/contracts';
import { createTestDb, createTestRedis, type TestDb, type TestRedis } from '@openora/core/testing';
import { DrizzleOutboxWriter, DrizzleProcessedEventLog } from '../../db/index.js';
import { createEventBus } from '../event-bus.js';
import { RedisStreamsBroker } from '../redis-streams-broker.js';

let testDb: TestDb;
let redis: TestRedis;

beforeAll(async () => {
  testDb = await createTestDb();
  redis = await createTestRedis();
});

afterAll(async () => {
  await Promise.all([testDb?.drop(), redis?.quit()]);
});

it('one event published twice runs a concurrent consumer once while the first run is still going', async () => {
  const broker = new RedisStreamsBroker(redis.client, { serviceName: 'svc', startId: '0' });
  let release = (): void => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  onTestFinished(async () => {
    release();
    await broker.close();
  });
  const bus = createEventBus({
    broker,
    outbox: new DrizzleOutboxWriter(),
    processedEvents: new DrizzleProcessedEventLog(testDb.drizzle.db),
  });
  const topic = `republished-${randomUUID()}`;
  const runs: string[] = [];
  bus.on(
    topic,
    async (_payload, envelope) => {
      runs.push(envelope?.eventId ?? '');
      await released;
    },
    { consumer: 'svc/republished', concurrency: 2 },
  );
  const envelope: EventEnvelope = {
    eventId: randomUUID(),
    topic,
    payload: {},
    occurredAt: new Date().toISOString(),
    schemaVersion: 1,
  };

  await broker.publish(envelope);
  await broker.publish(envelope);
  await vi.waitFor(() => expect(runs).toHaveLength(1), { timeout: 2_000 });
  await new Promise((resolve) => setTimeout(resolve, 300));
  release();

  await vi.waitFor(
    async () => expect((await redis.client.xPending(`oss:evt:${topic}`, 'svc')).pending).toBe(0),
    { timeout: 2_000 },
  );
  expect(runs).toEqual([envelope.eventId]);
});
