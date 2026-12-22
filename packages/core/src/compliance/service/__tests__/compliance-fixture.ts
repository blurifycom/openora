import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { vi } from 'vitest';
import { PLATFORM_CONFIG, PlatformConfigSchema, type Uuid } from '@openora/core/contracts';
import {
  Container,
  createEventBus,
  DRIZZLE,
  EVENT_BUS,
  eventOutbox,
  ModuleRegistryImpl,
  type CoreTokenCatalog,
  type Plugin,
  createDrizzleOutboxWriter,
  createDrizzleProcessedEventLog,
  createRedisStreamsBroker,
} from '@openora/core/server';
import type { TestDb, TestRedis } from '../../../testing/real-infra.js';

export function complianceServices(
  { drizzle }: TestDb,
  redis: TestRedis,
  plugins: readonly Plugin<CoreTokenCatalog>[],
) {
  const events = createEventBus({
    broker: createRedisStreamsBroker(redis.client, { serviceName: randomUUID() }),
    outbox: createDrizzleOutboxWriter(),
    processedEvents: createDrizzleProcessedEventLog({ db: drizzle.db }),
  });
  const container = new Container<CoreTokenCatalog>();
  container.register(DRIZZLE, () => drizzle);
  container.register(EVENT_BUS, () => events);
  container.register(PLATFORM_CONFIG, () => PlatformConfigSchema.parse({}));
  const registry = new ModuleRegistryImpl(container);
  vi.stubEnv('WITHDRAWAL_PIN_HMAC_SECRET', randomUUID());
  try {
    for (const plugin of plugins) {
      plugin.register(registry);
    }
  } finally {
    vi.unstubAllEnvs();
  }
  return { events, container };
}

export function userEvents(db: TestDb['drizzle']['db'], userId: Uuid, topic: string) {
  return db
    .select({ payload: eventOutbox.payload })
    .from(eventOutbox)
    .where(and(eq(eventOutbox.topic, topic), sql`${eventOutbox.payload} ->> 'userId' = ${userId}`));
}
