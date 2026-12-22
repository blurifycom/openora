import { or, isNull, inArray, eq, and, type SQL, sql, gt, desc } from 'drizzle-orm';
import {
  type Uuid,
  type ChatRoomReach,
  type ChatModerationScope,
  GLOBAL_CHAT_ROOM_ID,
  type ChatCooldownEntry,
} from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import { mapConcurrent, type DrizzleTx } from '@openora/core/server';
import { platformScopesFor } from '../../moderation/index.js';
import {
  chatMessage,
  chatRoom,
  chatRoomConfiguration,
  chatRoomMember,
} from '../../schema/index.js';
import type { ChatDeps } from '../shared/deps.js';
import { ChatPlayerMutedError } from '../shared/shared.errors.js';

export type SendThrottle = {
  roomId: Uuid | null;
  reach: ChatRoomReach;
  slowMode: { roomId: Uuid; slowModeSeconds: number } | null;
};

function messagesInScope(t: DrizzleTx, scope: ChatModerationScope, roomId: Uuid | null) {
  switch (scope) {
    case '__all':
      return undefined;
    case '__all_public':
      return or(
        isNull(chatMessage.roomId),
        inArray(
          chatMessage.roomId,
          t.select({ id: chatRoom.id }).from(chatRoom).where(eq(chatRoom.isPublic, true)),
        ),
      );
    case GLOBAL_CHAT_ROOM_ID:
      return isNull(chatMessage.roomId);
    case 'room':
      return messagesInRoom(roomId);
  }
}

function messagesInRoom(roomId: Uuid | null) {
  return roomId === null ? isNull(chatMessage.roomId) : eq(chatMessage.roomId, roomId);
}

export async function roomSendSettings(deps: ChatDeps, roomId: Uuid | null) {
  const [config] = await deps.drizzle.db
    .select({
      roomId: chatRoomConfiguration.roomId,
      readOnlyMode: chatRoomConfiguration.readOnlyMode,
      slowMode: chatRoomConfiguration.slowMode,
      slowModeSeconds: chatRoomConfiguration.slowModeSeconds,
    })
    .from(chatRoomConfiguration)
    .innerJoin(chatRoom, eq(chatRoomConfiguration.roomId, chatRoom.id))
    .where(
      roomId === null
        ? and(eq(chatRoom.slug, GLOBAL_CHAT_ROOM_ID), isNull(chatRoom.deletedAt))
        : eq(chatRoom.id, roomId),
    )
    .limit(1);
  if (config?.readOnlyMode) {
    throw new ChatPlayerMutedError(null, 'read_only');
  }
  return config?.slowMode && config.slowModeSeconds > 0
    ? { roomId: config.roomId, slowModeSeconds: config.slowModeSeconds }
    : null;
}

async function coveringCooldowns(
  deps: ChatDeps,
  { userId, roomId, reach }: { userId: User['id'] } & Pick<SendThrottle, 'roomId' | 'reach'>,
  tx?: DrizzleTx,
): Promise<ChatCooldownEntry[]> {
  const coveringScopes = platformScopesFor(reach);
  return (await deps.moderation.listCooldowns([userId], tx)).filter((cooldown) =>
    cooldown.scope === 'room'
      ? roomId !== null && cooldown.roomId === roomId
      : coveringScopes.includes(cooldown.scope),
  );
}

export async function sendThrottle(
  deps: ChatDeps,
  {
    userId,
    roomId,
    reach,
    slowMode,
  }: {
    userId: User['id'];
    roomId: Uuid | null;
    reach: ChatRoomReach;
    slowMode: SendThrottle['slowMode'];
  },
): Promise<SendThrottle | null> {
  if (slowMode) {
    return { roomId, reach, slowMode };
  }
  const cooldowns = await coveringCooldowns(deps, { userId, roomId, reach });
  return cooldowns.length > 0 ? { roomId, reach, slowMode } : null;
}

export async function assertSendWindowElapsed(
  deps: ChatDeps,
  t: DrizzleTx,
  userId: User['id'],
  { roomId, reach, slowMode }: SendThrottle,
) {
  const cooldowns = await coveringCooldowns(deps, { userId, roomId, reach }, t);
  const cooldownWindows = await mapConcurrent(cooldowns, 1, async (cooldown) => {
    const last = await lastUserMessageWithin(
      t,
      userId,
      messagesInScope(t, cooldown.scope, cooldown.roomId),
      cooldown.cooldownSeconds,
    );
    return last ? [{ ...last, seconds: cooldown.cooldownSeconds }] : [];
  });
  const slowModeLast =
    slowMode &&
    (await lastUserMessageWithin(t, userId, messagesInRoom(roomId), slowMode.slowModeSeconds));
  const slowModeWindows =
    slowMode && slowModeLast && !(await isSlowModeExempt(t, userId, slowMode.roomId))
      ? [{ ...slowModeLast, seconds: slowMode.slowModeSeconds }]
      : [];
  const windows = [...cooldownWindows.flat(), ...slowModeWindows];
  const [first] = windows;
  if (!first) {
    return;
  }
  const until = Math.max(
    ...windows.map(({ createdAt, seconds }) => createdAt.getTime() + seconds * 1000),
  );
  const retryAfterMs = Math.max(0, until - first.now.getTime());
  throw new ChatPlayerMutedError(new Date(until), 'slow_mode', retryAfterMs);
}

async function lastUserMessageWithin(
  t: DrizzleTx,
  userId: User['id'],
  rooms: SQL | undefined,
  seconds: number,
) {
  const [last] = await t
    .select({
      createdAt: chatMessage.createdAt,
      now: sql`now()`.mapWith(chatMessage.createdAt),
    })
    .from(chatMessage)
    .where(
      and(
        eq(chatMessage.userId, userId),
        rooms,
        eq(chatMessage.type, 'user'),
        gt(chatMessage.createdAt, sql`now() - make_interval(secs => ${seconds})`),
      ),
    )
    .orderBy(desc(chatMessage.createdAt))
    .limit(1);
  return last;
}

async function isSlowModeExempt(t: DrizzleTx, userId: User['id'], roomId: Uuid) {
  const [moderator] = await t
    .select({ id: chatRoomMember.id })
    .from(chatRoomMember)
    .where(
      and(
        eq(chatRoomMember.roomId, roomId),
        eq(chatRoomMember.userId, userId),
        inArray(chatRoomMember.role, ['moderator', 'owner']),
      ),
    )
    .limit(1);
  return moderator !== undefined;
}
