import { asc, desc, and, eq, isNull, count } from 'drizzle-orm';
import { type ClientMeta, chatBlockLockKey } from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import { pageToOffset, serializeRow, withAdvisoryXactLock } from '@openora/core/server';
import type { BlockedUserSortBy, SortOrder } from '../../contract/index.js';
import { chatUserBlock } from '../../schema/index.js';
import type { ChatDeps } from '../shared/deps.js';
import { usernamesFor } from './excluded-sender-ids-for.js';
import { relationSubject } from './relation-subject.js';
import { ChatSelfBlockError } from './relation.errors.js';

const BLOCKED_USER_SORT_COLUMNS = { createdAt: chatUserBlock.createdAt } as const satisfies Record<
  BlockedUserSortBy,
  unknown
>;

export async function listBlockedUsers(
  deps: ChatDeps,
  {
    blockerId,
    page,
    limit,
    sortBy,
    sortOrder,
  }: {
    blockerId: User['id'];
    page: number;
    limit: number;
    sortBy: BlockedUserSortBy;
    sortOrder: SortOrder;
  },
) {
  const dir = sortOrder === 'asc' ? asc : desc;
  const col = BLOCKED_USER_SORT_COLUMNS[sortBy];
  const where = and(eq(chatUserBlock.blockerId, blockerId), isNull(chatUserBlock.removedAt));
  const [rows, [{ n }]] = await Promise.all([
    deps.drizzle.db
      .select({ blockedId: chatUserBlock.blockedId, createdAt: chatUserBlock.createdAt })
      .from(chatUserBlock)
      .where(where)
      .orderBy(dir(col))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ n: count() }).from(chatUserBlock).where(where),
  ]);
  const usernameByUserId = await usernamesFor(
    deps,
    rows.map((r) => r.blockedId),
  );
  return {
    items: rows.map((r) =>
      serializeRow(
        { ...r, username: usernameByUserId.get(r.blockedId) ?? null },
        { dateFields: ['createdAt'] },
      ),
    ),
    total: Number(n),
    page,
    limit,
  };
}

export async function adminListBlockedUsers(
  deps: ChatDeps,
  {
    page,
    limit,
    sortBy,
    sortOrder,
  }: {
    page: number;
    limit: number;
    sortBy: BlockedUserSortBy;
    sortOrder: SortOrder;
  },
) {
  const dir = sortOrder === 'asc' ? asc : desc;
  const col = BLOCKED_USER_SORT_COLUMNS[sortBy];
  const where = isNull(chatUserBlock.removedAt);
  const [rows, [{ n }]] = await Promise.all([
    deps.drizzle.db
      .select({
        blockerId: chatUserBlock.blockerId,
        blockedId: chatUserBlock.blockedId,
        createdAt: chatUserBlock.createdAt,
      })
      .from(chatUserBlock)
      .where(where)
      .orderBy(dir(col))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ n: count() }).from(chatUserBlock).where(where),
  ]);
  return {
    items: rows.map((r) => serializeRow(r, { dateFields: ['createdAt'] })),
    total: Number(n),
    page,
    limit,
  };
}

export async function blockUser(
  deps: ChatDeps,
  blockerId: User['id'],
  blockedId: User['id'],
  meta?: ClientMeta,
) {
  if (blockerId === blockedId) {
    throw new ChatSelfBlockError();
  }

  const subject = await relationSubject(deps, blockerId, blockedId, meta);
  await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, chatBlockLockKey(blockerId, blockedId), async () => {
      const rows = await tx
        .insert(chatUserBlock)
        .values({ blockerId, blockedId })
        .onConflictDoNothing()
        .returning();
      if (rows.length === 0) {
        return;
      }
      const dissolved = await deps.socialCommands?.dissolveFriendshipOnBlock(
        tx,
        blockerId,
        blockedId,
        subject.actorPlayerId,
      );
      if (dissolved) {
        await deps.events.emitInTransaction(tx, 'social.friendship.removed', dissolved);
      }
      await deps.events.emitInTransaction(tx, 'chat.user.blocked', {
        blockerId,
        blockedId,
        ...subject,
      });
    }),
  );
  return { success: true } as const;
}

export async function unblockUser(
  deps: ChatDeps,
  blockerId: User['id'],
  blockedId: User['id'],
  meta?: ClientMeta,
) {
  const subject = await relationSubject(deps, blockerId, blockedId, meta);
  await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, chatBlockLockKey(blockerId, blockedId), async () => {
      const removed = await tx
        .update(chatUserBlock)
        .set({ removedAt: new Date() })
        .where(
          and(
            eq(chatUserBlock.blockerId, blockerId),
            eq(chatUserBlock.blockedId, blockedId),
            isNull(chatUserBlock.removedAt),
          ),
        )
        .returning();
      if (removed.length > 0) {
        await deps.events.emitInTransaction(tx, 'chat.user.unblocked', {
          blockerId,
          blockedId,
          ...subject,
        });
      }
    }),
  );
  return { success: true } as const;
}
