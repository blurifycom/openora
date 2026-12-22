import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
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
  waitForRowLockWaiter,
  waitForTupleLockWaiter,
  type TestDb,
  type TestRedis,
} from '../../../testing/real-infra.js';
import { seedUser, uniqueUsername } from '../../../testing/seed-player.js';
import { user } from '../schema/index.js';
import { createPlayEligibilityPublisher } from '../service/eligibility/play-eligibility-publisher.js';
import { createDrizzleUserCommands } from '../service/registration/drizzle-user-commands.js';

let testDb: TestDb;
let redis: TestRedis;

beforeAll(async () => {
  testDb = await createTestDb();
  redis = await createTestRedis();
});

afterAll(async () => {
  await Promise.all([testDb?.drop(), redis?.quit()]);
});

function userCommands() {
  const { drizzle } = testDb;
  const events = createEventBus({
    broker: createRedisStreamsBroker(redis.client, { serviceName: randomUUID() }),
    outbox: createDrizzleOutboxWriter(),
    processedEvents: createDrizzleProcessedEventLog({ db: drizzle.db }),
  });
  return createDrizzleUserCommands({
    drizzle,
    playEligibility: createPlayEligibilityPublisher({
      drizzle,
      events,
      projection: () => undefined,
    }),
  });
}

it('holds the user row from the name check to the write when no transaction is passed', async () => {
  const { db } = testDb.drizzle;
  const legacy = uniqueUsername('Support');
  const allowed = uniqueUsername('lucky');
  const account = await seedUser(testDb, { username: legacy, name: legacy });
  const commands = userCommands();
  let holdRow = () => {};
  const rowHeld = new Promise<void>((resolve) => {
    holdRow = resolve;
  });
  let releaseRow = () => {};
  const holderDone = new Promise<void>((resolve) => {
    releaseRow = resolve;
  });

  const holder = db.transaction(async (tx) => {
    await tx.select({ id: user.id }).from(user).where(eq(user.id, account.id)).for('no key update');
    holdRow();
    await holderDone;
  });
  await rowHeld;
  const resend = commands.setUsername(account.id, legacy.toLowerCase());
  await waitForRowLockWaiter(testDb);
  const staffRename = (async () => {
    await db.update(user).set({ username: allowed }).where(eq(user.id, account.id));
  })();
  await waitForTupleLockWaiter(testDb);
  releaseRow();
  await Promise.all([holder, resend, staffRename]);

  const [row] = await db
    .select({ username: user.username })
    .from(user)
    .where(eq(user.id, account.id));
  expect(row?.username).toBe(allowed);
});

it('refuses a name another account holds with a conflict when no transaction is passed', async () => {
  const taken = await seedUser(testDb);
  const account = await seedUser(testDb);

  await expect(userCommands().setUsername(account.id, taken.username)).rejects.toMatchObject({
    code: 'CONFLICT',
  });
});
