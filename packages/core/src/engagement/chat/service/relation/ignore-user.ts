import { asc, desc, and, eq, isNull, count } from 'drizzle-orm';
import type { ClientMeta } from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import { pageToOffset, serializeRow } from '@openora/core/server';
import type { IgnoredUserSortBy, SortOrder } from '../../contract/index.js';
import { chatUserIgnore } from '../../schema/index.js';
import type { ChatDeps } from '../shared/deps.js';
import { usernamesFor } from './excluded-sender-ids-for.js';
import { relationSubject } from './relation-subject.js';
import { ChatSelfIgnoreError } from './relation.errors.js';

const IGNORED_USER_SORT_COLUMNS = {
  createdAt: chatUserIgnore.createdAt,
} as const satisfies Record<IgnoredUserSortBy, unknown>;

export async function listIgnoredUsers(
  deps: ChatDeps,
  {
    ignorerId,
    page,
    limit,
    sortBy,
    sortOrder,
  }: {
    ignorerId: User['id'];
    page: number;
    limit: number;
    sortBy: IgnoredUserSortBy;
    sortOrder: SortOrder;
  },
) {
  const dir = sortOrder === 'asc' ? asc : desc;
  const col = IGNORED_USER_SORT_COLUMNS[sortBy];
  const where = and(eq(chatUserIgnore.ignorerId, ignorerId), isNull(chatUserIgnore.removedAt));
  const [rows, [{ n }]] = await Promise.all([
    deps.drizzle.db
      .select({ ignoredId: chatUserIgnore.ignoredId, createdAt: chatUserIgnore.createdAt })
      .from(chatUserIgnore)
      .where(where)
      .orderBy(dir(col))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ n: count() }).from(chatUserIgnore).where(where),
  ]);
  const usernameByUserId = await usernamesFor(
    deps,
    rows.map((r) => r.ignoredId),
  );
  return {
    items: rows.map((r) =>
      serializeRow(
        { ...r, username: usernameByUserId.get(r.ignoredId) ?? null },
        { dateFields: ['createdAt'] },
      ),
    ),
    total: Number(n),
    page,
    limit,
  };
}

export async function adminListIgnoredUsers(
  deps: ChatDeps,
  {
    page,
    limit,
    sortBy,
    sortOrder,
  }: {
    page: number;
    limit: number;
    sortBy: IgnoredUserSortBy;
    sortOrder: SortOrder;
  },
) {
  const dir = sortOrder === 'asc' ? asc : desc;
  const col = IGNORED_USER_SORT_COLUMNS[sortBy];
  const where = isNull(chatUserIgnore.removedAt);
  const [rows, [{ n }]] = await Promise.all([
    deps.drizzle.db
      .select({
        ignorerId: chatUserIgnore.ignorerId,
        ignoredId: chatUserIgnore.ignoredId,
        createdAt: chatUserIgnore.createdAt,
      })
      .from(chatUserIgnore)
      .where(where)
      .orderBy(dir(col))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ n: count() }).from(chatUserIgnore).where(where),
  ]);
  return {
    items: rows.map((r) => serializeRow(r, { dateFields: ['createdAt'] })),
    total: Number(n),
    page,
    limit,
  };
}

export async function ignoreUser(
  deps: ChatDeps,
  ignorerId: User['id'],
  ignoredId: User['id'],
  meta?: ClientMeta,
) {
  if (ignorerId === ignoredId) {
    throw new ChatSelfIgnoreError();
  }

  const subject = await relationSubject(deps, ignorerId, ignoredId, meta);
  await deps.drizzle.db.transaction(async (tx) => {
    const inserted = await tx
      .insert(chatUserIgnore)
      .values({ ignorerId, ignoredId })
      .onConflictDoNothing()
      .returning();
    if (inserted.length > 0) {
      await deps.events.emitInTransaction(tx, 'chat.user.ignored', {
        ignorerId,
        ignoredId,
        ...subject,
      });
    }
  });
  return { success: true } as const;
}

export async function unignoreUser(
  deps: ChatDeps,
  ignorerId: User['id'],
  ignoredId: User['id'],
  meta?: ClientMeta,
) {
  const subject = await relationSubject(deps, ignorerId, ignoredId, meta);
  await deps.drizzle.db.transaction(async (tx) => {
    const removed = await tx
      .update(chatUserIgnore)
      .set({ removedAt: new Date() })
      .where(
        and(
          eq(chatUserIgnore.ignorerId, ignorerId),
          eq(chatUserIgnore.ignoredId, ignoredId),
          isNull(chatUserIgnore.removedAt),
        ),
      )
      .returning();
    if (removed.length > 0) {
      await deps.events.emitInTransaction(tx, 'chat.user.unignored', {
        ignorerId,
        ignoredId,
        ...subject,
      });
    }
  });
  return { success: true } as const;
}
