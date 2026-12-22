import { or, and, eq, SQL, desc, count } from 'drizzle-orm';
import {
  type Uuid,
  type AccountReader,
  type IdentityReader,
  playerIdsOf,
} from '@openora/core/contracts';
import {
  createLogger,
  serializeRow,
  type DrizzleService,
  type EventBus,
  pageToOffset,
} from '@openora/core/server';
import { friendship } from '../schema/index.js';

export const socialLogger = createLogger('social');

export type FriendshipRow = typeof friendship.$inferSelect;

export function toFriendshipDto(row: FriendshipRow) {
  return serializeRow(row, {
    dateFields: ['createdAt', 'acceptedAt', 'refusedAt'],
  });
}

export function acceptedPayload(row: FriendshipRow, accepterId: Uuid, accepterUsername: string) {
  return {
    friendshipId: row.id,
    requesterId: row.requesterId,
    addresseeId: row.addresseeId,
    accepterId,
    accepterUsername,
  };
}

export function pairCondition(userA: Uuid, userB: Uuid) {
  return or(
    and(eq(friendship.requesterId, userA), eq(friendship.addresseeId, userB)),
    and(eq(friendship.requesterId, userB), eq(friendship.addresseeId, userA)),
  );
}

export type SocialDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  accounts: AccountReader;
  identityReader: Pick<IdentityReader, 'getPlayerIdByUserIdSafe'>;
};

export function createSocialDeps(
  drizzle: DrizzleService,
  events: EventBus,
  accounts: AccountReader,
): SocialDeps {
  return { drizzle, events, accounts, identityReader: playerIdsOf(accounts, socialLogger) };
}

export async function pagedFriendships(
  deps: SocialDeps,
  where: SQL | undefined,
  page: number,
  limit: number,
) {
  const [rows, countRows] = await Promise.all([
    deps.drizzle.db
      .select({
        id: friendship.id,
        requesterId: friendship.requesterId,
        addresseeId: friendship.addresseeId,
        createdAt: friendship.createdAt,
      })
      .from(friendship)
      .where(where)
      .orderBy(desc(friendship.createdAt))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ n: count() }).from(friendship).where(where),
  ]);
  return { rows, total: Number(countRows[0]?.n ?? 0) };
}

export async function playersWithUsername(deps: SocialDeps, userIds: readonly Uuid[]) {
  const accounts = await deps.accounts.getAccounts(userIds, { fresh: true });
  return [...accounts.values()].flatMap(({ userId, username, avatarUrl, player }) =>
    player ? [{ ...player, userId, username, avatarUrl }] : [],
  );
}
