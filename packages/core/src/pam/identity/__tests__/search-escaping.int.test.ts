import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  createEventBus,
  createDrizzleOutboxWriter,
  createDrizzleProcessedEventLog,
  createRedisStreamsBroker,
} from '@openora/core/server';
import {
  createTestDb,
  createTestRedis,
  type TestDb,
  type TestRedis,
} from '../../../testing/real-infra.js';
import { seedUser } from '../../../testing/seed-player.js';
import { createIdentityReaderService } from '../adapters/identity-reader.service.js';
import { createDrizzleAdminUserDirectory } from '../admin-user-directory.js';
import { session } from '../schema/index.js';
import { createPlayEligibilityPublisher } from '../service/eligibility/play-eligibility-publisher.js';
import { listAllActiveSessions } from '../service/session/list-all-active-sessions.js';

let testDb: TestDb;
let redis: TestRedis;

beforeAll(async () => {
  testDb = await createTestDb();
  redis = await createTestRedis();
});

afterAll(async () => {
  await Promise.all([testDb?.drop(), redis?.quit()]);
});

function eventBus() {
  return createEventBus({
    broker: createRedisStreamsBroker(redis.client, { serviceName: randomUUID() }),
    outbox: createDrizzleOutboxWriter(),
    processedEvents: createDrizzleProcessedEventLog({ db: testDb.drizzle.db }),
  });
}

async function seedWildcardPair() {
  const tag = randomUUID().slice(0, 8);
  const literal = await seedUser(testDb, { email: `${tag}a_b@test.dev` });
  const lookalike = await seedUser(testDb, { email: `${tag}axb@test.dev` });
  return { term: `${tag}a_b`, literal, lookalike };
}

it('matches a wildcard in the admin user search literally', async () => {
  const { term, literal } = await seedWildcardPair();
  const { drizzle } = testDb;
  const events = eventBus();
  const directory = createDrizzleAdminUserDirectory({
    drizzle,
    events,
    playEligibility: createPlayEligibilityPublisher({
      drizzle,
      events,
      projection: () => undefined,
    }),
  });

  const { rows, total } = await directory.list({ page: 1, limit: 10, search: term });

  expect(rows.map((row) => row.id)).toEqual([literal.id]);
  expect(total).toBe(1);
});

it('matches a wildcard in the active session search literally', async () => {
  const { term, literal, lookalike } = await seedWildcardPair();
  const { drizzle } = testDb;
  await drizzle.db.insert(session).values(
    [literal, lookalike].map((account) => ({
      userId: account.id,
      token: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000),
    })),
  );
  const deps = {
    drizzle,
    events: eventBus(),
    identityReader: createIdentityReaderService({ drizzle }),
  };

  const { items, total } = await listAllActiveSessions(deps, {
    page: 1,
    limit: 10,
    query: term,
  });

  expect(items.map((item) => item.userId)).toEqual([literal.id]);
  expect(total).toBe(1);
});
