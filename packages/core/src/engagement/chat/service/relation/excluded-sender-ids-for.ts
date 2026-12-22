import { and, eq, isNull } from 'drizzle-orm';
import type { User } from '@openora/core/pam/schema/identity';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import { chatUserBlock, chatUserIgnore } from '../../schema/index.js';
import type { ChatDeps } from '../shared/deps.js';

async function blockedIdsFor(deps: ChatDeps, viewerId: User['id']) {
  const rows = await deps.drizzle.db
    .select({ blockedId: chatUserBlock.blockedId })
    .from(chatUserBlock)
    .where(and(eq(chatUserBlock.blockerId, viewerId), isNull(chatUserBlock.removedAt)));
  return new Set(rows.map((r) => r.blockedId));
}

async function ignoredIdsFor(deps: ChatDeps, viewerId: User['id']) {
  const rows = await deps.drizzle.db
    .select({ ignoredId: chatUserIgnore.ignoredId })
    .from(chatUserIgnore)
    .where(and(eq(chatUserIgnore.ignorerId, viewerId), isNull(chatUserIgnore.removedAt)));
  return new Set(rows.map((r) => r.ignoredId));
}

export async function excludedSenderIdsFor(deps: ChatDeps, viewerId: User['id']) {
  const [blocked, ignored] = await Promise.all([
    blockedIdsFor(deps, viewerId),
    ignoredIdsFor(deps, viewerId),
  ]);
  return new Set([...blocked, ...ignored]);
}

export async function usernamesFor(deps: ChatDeps, userIds: readonly User['id'][]) {
  const accounts = await deps.accounts.getAccounts(userIds);
  return new Map(
    [...accounts.values()].flatMap((a) => (a.player ? [[a.userId, a.username] as const] : [])),
  );
}

export async function getExcludedUserIds(
  deps: ChatDeps,
  viewerId: User['id'],
): Promise<User['id'][]> {
  return [...(await excludedSenderIdsFor(deps, viewerId))];
}

export async function getBlockedUserIds(deps: ChatDeps, viewerId: User['id']): Promise<string[]> {
  return [...(await blockedIdsFor(deps, viewerId))];
}

export async function getBlockerIds(deps: ChatDeps, userId: User['id']): Promise<string[]> {
  const rows = await deps.drizzle.db
    .select({ blockerId: chatUserBlock.blockerId })
    .from(chatUserBlock)
    .where(and(eq(chatUserBlock.blockedId, userId), isNull(chatUserBlock.removedAt)));
  return rows.map((row) => row.blockerId);
}

export async function isBlocked(
  tx: DrizzleDb | DrizzleTx,
  blockerId: User['id'],
  blockedId: User['id'],
): Promise<boolean> {
  const [row] = await tx
    .select({ blockedId: chatUserBlock.blockedId })
    .from(chatUserBlock)
    .where(
      and(
        eq(chatUserBlock.blockerId, blockerId),
        eq(chatUserBlock.blockedId, blockedId),
        isNull(chatUserBlock.removedAt),
      ),
    )
    .limit(1);
  return row !== undefined;
}

export async function isIgnored(deps: ChatDeps, ignorerId: User['id'], ignoredId: User['id']) {
  const [row] = await deps.drizzle.db
    .select({ ignoredId: chatUserIgnore.ignoredId })
    .from(chatUserIgnore)
    .where(
      and(
        eq(chatUserIgnore.ignorerId, ignorerId),
        eq(chatUserIgnore.ignoredId, ignoredId),
        isNull(chatUserIgnore.removedAt),
      ),
    )
    .limit(1);
  return row !== undefined;
}
