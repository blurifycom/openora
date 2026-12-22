import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import type { MessageBrokerAdapter } from '@openora/core/contracts';
import {
  createEventBus,
  createDrizzleOutboxWriter,
  createDrizzleProcessedEventLog,
} from '@openora/core/server';
import { createDrizzleAccountReader } from '../../../testing/account-reader-fixture.js';
import { createTestDb, type TestDb } from '../../../testing/real-infra.js';
import { seedPlayerWithUser } from '../../../testing/seed-player.js';
import { friendship } from '../schema/index.js';
import { RequestAlreadyPendingError } from '../service/social.errors.js';
import { createSocialDeps, type SocialDeps } from '../service/friendships.service.js';
import { sendFriendRequest } from '../service/send-friend-request.service.js';

let db: TestDb;
let social: SocialDeps;

beforeAll(async () => {
  db = await createTestDb();
  const broker: MessageBrokerAdapter = {
    publish: () => undefined,
    subscribe: () => () => undefined,
    close: () => Promise.resolve(),
  };
  const events = createEventBus({
    broker,
    outbox: createDrizzleOutboxWriter(),
    processedEvents: createDrizzleProcessedEventLog({ db: db.drizzle.db }),
  });
  social = createSocialDeps(
    db.drizzle,
    events,
    createDrizzleAccountReader({ drizzle: db.drizzle }),
  );
}, 120_000);

afterAll(async () => {
  await db?.drop();
});

describe('friend requests', () => {
  it('refuses concurrent duplicate requests and persists one pending friendship', async () => {
    const [a, b] = await Promise.all([seedPlayerWithUser(db), seedPlayerWithUser(db)]);
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => sendFriendRequest(social, a.account.id, b.account.id)),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(rejected).toHaveLength(5);
    for (const result of rejected) {
      expect(result.reason).toBeInstanceOf(RequestAlreadyPendingError);
    }
    const rows = await db.drizzle.db
      .select()
      .from(friendship)
      .where(
        and(eq(friendship.requesterId, a.account.id), eq(friendship.addresseeId, b.account.id)),
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.acceptedAt).toBeNull();
    await expect(sendFriendRequest(social, a.account.id, b.account.id)).rejects.toBeInstanceOf(
      RequestAlreadyPendingError,
    );
  });
});
