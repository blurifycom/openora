import { type SQL, sql, and, isNull, lte, or, eq, isNotNull, asc } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { AuditWritePort, AuditAction, Uuid } from '@openora/core/contracts';
import { type DrizzleTx, DrizzleService, mapConcurrent } from '@openora/core/server';
import {
  chatMute,
  chatPlatformBan,
  chatPlayerCooldown,
  chatRoomBan,
  chatRoomMute,
} from '../../schema/index.js';

type ExpiringTable = typeof chatMute | typeof chatPlatformBan | typeof chatPlayerCooldown;

const EXPIRY_SWEEP_BATCH_SIZE = 500;

export async function retireLapsedRows(
  tx: DrizzleTx,
  table: ExpiringTable | typeof chatRoomBan | typeof chatRoomMute,
  active: SQL | undefined,
  now: Date,
) {
  await tx
    .update(table)
    .set({ liftedAt: sql`${table.expiresAt}` })
    .where(and(active, isNull(table.liftedAt), lte(table.expiresAt, now)));
}

export type ModerationExpiryDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
};

export async function sweepExpiredModeration(deps: ModerationExpiryDeps) {
  const mutes = await recordLapsedRows(deps, {
    table: chatMute,
    action: 'chat.mute.expired',
    resourceType: 'chat_mute',
  });
  const bans = await recordLapsedRows(deps, {
    table: chatPlatformBan,
    action: 'chat.platform_ban.expired',
    resourceType: 'chat_platform_ban',
  });
  const cooldowns = await recordLapsedRows(
    deps,
    {
      table: chatPlayerCooldown,
      action: 'chat.cooldown.expired',
      resourceType: 'chat_player_cooldown',
    },
    { cooldownSeconds: chatPlayerCooldown.cooldownSeconds },
  );
  return { mutes, bans, cooldowns } as const;
}

type ExpiringKind = { table: ExpiringTable; action: AuditAction; resourceType: string };

async function recordLapsedRows(
  deps: ModerationExpiryDeps,
  kind: ExpiringKind,
  details: Record<string, AnyPgColumn> = {},
) {
  const { table } = kind;
  const now = new Date();
  const due = await deps.drizzle.db
    .select({
      ...details,
      id: table.id,
      userId: table.userId,
      roomId: table.roomId,
      scope: table.scope,
      reason: table.reason,
      expiresAt: table.expiresAt,
    })
    .from(table)
    .where(
      and(
        or(isNull(table.liftedAt), eq(table.liftedAt, table.expiresAt)),
        isNotNull(table.expiresAt),
        lte(table.expiresAt, now),
        isNull(table.expiryRecordedAt),
      ),
    )
    .orderBy(asc(table.expiresAt))
    .limit(EXPIRY_SWEEP_BATCH_SIZE);

  const outcomes = await mapConcurrent(due, 1, (row) => recordLapsedRow(deps, kind, row));
  return outcomes.filter(Boolean).length;
}

export async function recordLapsedRow(
  deps: ModerationExpiryDeps,
  { table, action, resourceType }: ExpiringKind,
  {
    id,
    expiresAt,
    ...before
  }: {
    id: Uuid;
    userId: Uuid;
    roomId: Uuid | null;
    scope: string;
    reason: string;
    expiresAt: Date | null;
  },
) {
  return deps.drizzle.db.transaction(async (tx) => {
    const claimed = await tx
      .update(table)
      .set({ expiryRecordedAt: new Date() })
      .where(
        and(
          eq(table.id, id),
          or(isNull(table.liftedAt), eq(table.liftedAt, table.expiresAt)),
          isNull(table.expiryRecordedAt),
        ),
      )
      .returning({ id: table.id });
    if (claimed.length === 0) {
      return false;
    }
    await deps.audit.recordInTransaction(tx, {
      actorId: null,
      actorType: 'system',
      action,
      resourceType,
      resourceId: id,
      before: { ...before, expiresAt: expiresAt?.toISOString() ?? null },
      after: {
        userId: before.userId,
        scope: before.scope,
        roomId: before.roomId,
        liftedAt: expiresAt?.toISOString() ?? null,
      },
    });
    return true;
  });
}
