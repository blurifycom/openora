import { type SQL } from 'drizzle-orm';
import { and, eq, isNull, or, gt, inArray, desc } from 'drizzle-orm';
import type {
  AuditWritePort,
  Uuid,
  ChatModerationRoomId,
  ClientMeta,
  ChatCooldownEntry,
  ChatModerationScope,
} from '@openora/core/contracts';
import { DrizzleService, withAdvisoryXactLock, type DrizzleTx } from '@openora/core/server';
import { resolveModerationTarget } from '../../moderation/index.js';
import { chatPlayerCooldown } from '../../schema/index.js';
import { retireLapsedRows } from './sweep-expired-moderation.js';

export type CooldownDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
};

function liftCurrentCooldown(t: DrizzleTx, current: SQL | undefined, actorId: Uuid, now: Date) {
  return t
    .update(chatPlayerCooldown)
    .set({ liftedAt: now, liftedBy: actorId })
    .where(current)
    .returning({
      id: chatPlayerCooldown.id,
      cooldownSeconds: chatPlayerCooldown.cooldownSeconds,
      reason: chatPlayerCooldown.reason,
      expiresAt: chatPlayerCooldown.expiresAt,
    });
}

export async function setCooldown(
  deps: CooldownDeps,
  {
    userId,
    roomId,
    cooldownSeconds,
    durationSeconds,
    reason,
    actorId,
    ip,
    userAgent,
  }: {
    userId: Uuid;
    roomId: ChatModerationRoomId;
    cooldownSeconds: number;
    durationSeconds: number | null;
    reason: string;
    actorId: Uuid;
  } & ClientMeta,
) {
  const target = await resolveModerationTarget(deps.drizzle.db, roomId, { validate: true });
  const expiresAt = durationSeconds === null ? null : new Date(Date.now() + durationSeconds * 1000);
  await deps.drizzle.db.transaction((t) =>
    withAdvisoryXactLock(t, `chat-cooldown:${userId}`, async () => {
      const now = new Date();
      const targetCooldowns = and(
        eq(chatPlayerCooldown.userId, userId),
        eq(chatPlayerCooldown.scope, target.scope),
        target.roomId
          ? eq(chatPlayerCooldown.roomId, target.roomId)
          : isNull(chatPlayerCooldown.roomId),
        isNull(chatPlayerCooldown.liftedAt),
      );
      await retireLapsedRows(t, chatPlayerCooldown, targetCooldowns, now);
      const [previous] = await liftCurrentCooldown(t, targetCooldowns, actorId, now);
      const [created] = await t
        .insert(chatPlayerCooldown)
        .values({
          userId,
          roomId: target.roomId,
          scope: target.scope,
          cooldownSeconds,
          reason,
          createdBy: actorId,
          expiresAt,
        })
        .returning({ id: chatPlayerCooldown.id });
      await deps.audit.recordInTransaction(t, {
        actorId,
        actorType: 'admin',
        action: 'chat.cooldown.created',
        resourceType: 'chat_player_cooldown',
        resourceId: created.id,
        before: previous
          ? {
              cooldownId: previous.id,
              cooldownSeconds: previous.cooldownSeconds,
              reason: previous.reason,
              expiresAt: previous.expiresAt?.toISOString() ?? null,
            }
          : null,
        after: {
          userId,
          scope: target.scope,
          roomId: target.roomId,
          cooldownSeconds,
          reason,
          durationSeconds,
          expiresAt: expiresAt?.toISOString() ?? null,
        },
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
    }),
  );
  return { success: true } as const;
}

export async function liftCooldown(
  deps: CooldownDeps,
  {
    userId,
    roomId,
    reason,
    actorId,
    ip,
    userAgent,
  }: { userId: Uuid; roomId: ChatModerationRoomId; reason?: string; actorId: Uuid } & ClientMeta,
) {
  const { scope, roomId: concreteRoomId } = await resolveModerationTarget(deps.drizzle.db, roomId, {
    validate: false,
  });
  await deps.drizzle.db.transaction((t) =>
    withAdvisoryXactLock(t, `chat-cooldown:${userId}`, async () => {
      const liftedAt = new Date();
      const [lifted] = await t
        .update(chatPlayerCooldown)
        .set({ liftedAt, liftedBy: actorId })
        .where(
          and(
            eq(chatPlayerCooldown.userId, userId),
            or(isNull(chatPlayerCooldown.expiresAt), gt(chatPlayerCooldown.expiresAt, liftedAt)),
            eq(chatPlayerCooldown.scope, scope),
            concreteRoomId === null
              ? isNull(chatPlayerCooldown.roomId)
              : eq(chatPlayerCooldown.roomId, concreteRoomId),
            isNull(chatPlayerCooldown.liftedAt),
          ),
        )
        .returning({
          id: chatPlayerCooldown.id,
          cooldownSeconds: chatPlayerCooldown.cooldownSeconds,
          reason: chatPlayerCooldown.reason,
          expiresAt: chatPlayerCooldown.expiresAt,
        });
      if (!lifted) {
        return;
      }
      await deps.audit.recordInTransaction(t, {
        actorId,
        actorType: 'admin',
        action: 'chat.cooldown.lifted',
        resourceType: 'chat_player_cooldown',
        resourceId: lifted.id,
        before: {
          cooldownSeconds: lifted.cooldownSeconds,
          reason: lifted.reason,
          expiresAt: lifted.expiresAt?.toISOString() ?? null,
        },
        after: {
          userId,
          scope,
          roomId: concreteRoomId,
          liftedAt: liftedAt.toISOString(),
          reason: reason ?? null,
        },
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
    }),
  );
  return { success: true } as const;
}

export async function listCooldowns(
  deps: CooldownDeps,
  userIds?: readonly Uuid[],
  tx?: unknown,
): Promise<ChatCooldownEntry[]> {
  const db = tx === undefined ? deps.drizzle.db : (tx as DrizzleTx);
  const rows = await db
    .select({
      id: chatPlayerCooldown.id,
      userId: chatPlayerCooldown.userId,
      roomId: chatPlayerCooldown.roomId,
      scope: chatPlayerCooldown.scope,
      cooldownSeconds: chatPlayerCooldown.cooldownSeconds,
      reason: chatPlayerCooldown.reason,
      createdBy: chatPlayerCooldown.createdBy,
      createdAt: chatPlayerCooldown.createdAt,
      expiresAt: chatPlayerCooldown.expiresAt,
    })
    .from(chatPlayerCooldown)
    .where(
      and(
        isNull(chatPlayerCooldown.liftedAt),
        or(isNull(chatPlayerCooldown.expiresAt), gt(chatPlayerCooldown.expiresAt, new Date())),
        userIds ? inArray(chatPlayerCooldown.userId, userIds) : undefined,
      ),
    )
    .orderBy(desc(chatPlayerCooldown.createdAt));
  return rows.map((row) => ({
    ...row,
    scope: row.scope as ChatModerationScope,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
  }));
}
