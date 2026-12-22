import { and, eq, isNull, asc, desc } from 'drizzle-orm';
import { GLOBAL_CHAT_ROOM_ID, type ClientMeta } from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import { type DrizzleTx, findOneOrThrow } from '@openora/core/server';
import type {
  ChatRoom,
  CreateRoomRuleInput,
  ChatRoomRule,
  RoomRuleIdInput,
} from '../../contract/index.js';
import { chatRoom, chatRoomMember, chatRoomRule } from '../../schema/index.js';
import { assertRoomModerator } from '../moderation/assert-room-moderator.js';
import type { ChatDeps } from '../shared/deps.js';
import { ChatRoomNotFoundError, ChatRoomNotMemberError } from '../shared/shared.errors.js';
import { adminRoomWrite } from './admin-room-write.js';
import { ChatRoomRuleNotFoundError } from './room.errors.js';
import { toRule } from './room.mappers.js';
import type { ChatAuditActorType } from './room.types.js';

export async function listRoomRules(
  deps: ChatDeps,
  roomReference: ChatRoom['id'] | typeof GLOBAL_CHAT_ROOM_ID,
  viewerId?: User['id'],
) {
  const isGlobalRoom = roomReference === GLOBAL_CHAT_ROOM_ID;
  const [room] = await deps.drizzle.db
    .select({ id: chatRoom.id, slug: chatRoom.slug, isPublic: chatRoom.isPublic })
    .from(chatRoom)
    .where(
      and(
        isGlobalRoom ? eq(chatRoom.slug, GLOBAL_CHAT_ROOM_ID) : eq(chatRoom.id, roomReference),
        isNull(chatRoom.deletedAt),
      ),
    )
    .limit(1);
  if (!room) {
    throw new ChatRoomNotFoundError(roomReference);
  }
  if (!room.isPublic) {
    if (!viewerId) {
      throw new ChatRoomNotMemberError(room.id);
    }
    const [member] = await deps.drizzle.db
      .select({ id: chatRoomMember.id })
      .from(chatRoomMember)
      .where(and(eq(chatRoomMember.roomId, room.id), eq(chatRoomMember.userId, viewerId)))
      .limit(1);
    if (!member) {
      throw new ChatRoomNotMemberError(room.id);
    }
  }
  const rows = await deps.drizzle.db
    .select()
    .from(chatRoomRule)
    .where(eq(chatRoomRule.roomId, room.id))
    .orderBy(asc(chatRoomRule.orderNum), asc(chatRoomRule.createdAt));
  return rows.map(toRule);
}

export async function createRoomRule(
  deps: ChatDeps,
  {
    roomId,
    actorId,
    orderNum,
    content,
    ip,
    userAgent,
  }: {
    roomId: ChatRoom['id'];
    actorId: User['id'];
    orderNum?: number;
    content: string;
  } & ClientMeta,
) {
  await assertRoomModerator(deps.drizzle.db, roomId, actorId);
  const created = await deps.drizzle.db.transaction((tx) =>
    insertRoomRule(deps, tx, {
      roomId,
      actorId,
      actorType: 'player',
      orderNum,
      content,
      ip,
      userAgent,
    }),
  );
  return toRule(created);
}

export async function adminCreateRoomRule(
  deps: ChatDeps,
  input: CreateRoomRuleInput & { actorId: User['id'] } & ClientMeta,
) {
  const created = await adminRoomWrite(deps, input.roomId, (tx) =>
    insertRoomRule(deps, tx, { ...input, actorType: 'admin' }),
  );
  return toRule(created);
}

async function appendedOrderNum(tx: DrizzleTx, roomId: CreateRoomRuleInput['roomId']) {
  const [last] = await tx
    .select({ orderNum: chatRoomRule.orderNum })
    .from(chatRoomRule)
    .where(eq(chatRoomRule.roomId, roomId))
    .orderBy(desc(chatRoomRule.orderNum))
    .limit(1);
  return Math.min((last?.orderNum ?? 0) + 1, 2 ** 31 - 1);
}

async function insertRoomRule(
  deps: ChatDeps,
  tx: DrizzleTx,
  {
    roomId,
    actorId,
    actorType,
    orderNum,
    content,
    ip,
    userAgent,
  }: CreateRoomRuleInput & {
    actorId: User['id'];
    actorType: ChatAuditActorType;
  } & ClientMeta,
) {
  const nextOrder = orderNum === undefined ? await appendedOrderNum(tx, roomId) : orderNum;
  const [rule] = await tx
    .insert(chatRoomRule)
    .values({ roomId, createdBy: actorId, orderNum: nextOrder, content })
    .returning();
  await deps.audit.recordInTransaction(tx, {
    actorId,
    actorType,
    action: 'chat.room.rule.created',
    resourceType: 'chat_room_rule',
    resourceId: rule.id,
    after: { roomId, orderNum: rule.orderNum, content: rule.content },
    ip: ip ?? null,
    userAgent: userAgent ?? null,
  });
  return rule;
}

export async function deleteRoomRule(
  deps: ChatDeps,
  {
    roomId,
    id,
    actorId,
    ip,
    userAgent,
  }: {
    roomId: ChatRoom['id'];
    id: ChatRoomRule['id'];
    actorId: User['id'];
  } & ClientMeta,
) {
  await assertRoomModerator(deps.drizzle.db, roomId, actorId);
  await deps.drizzle.db.transaction((tx) =>
    removeRoomRule(deps, tx, { roomId, id, actorId, actorType: 'player', ip, userAgent }),
  );
  return { success: true } as const;
}

export async function adminDeleteRoomRule(
  deps: ChatDeps,
  input: RoomRuleIdInput & { actorId: User['id'] } & ClientMeta,
) {
  await adminRoomWrite(deps, input.roomId, (tx) =>
    removeRoomRule(deps, tx, { ...input, actorType: 'admin' }),
  );
  return { success: true } as const;
}

async function removeRoomRule(
  deps: ChatDeps,
  tx: DrizzleTx,
  {
    roomId,
    id,
    actorId,
    actorType,
    ip,
    userAgent,
  }: RoomRuleIdInput & {
    actorId: User['id'];
    actorType: ChatAuditActorType;
  } & ClientMeta,
) {
  const deleted = findOneOrThrow(
    await tx
      .delete(chatRoomRule)
      .where(and(eq(chatRoomRule.id, id), eq(chatRoomRule.roomId, roomId)))
      .returning(),
    new ChatRoomRuleNotFoundError(id),
  );
  await deps.audit.recordInTransaction(tx, {
    actorId,
    actorType,
    action: 'chat.room.rule.deleted',
    resourceType: 'chat_room_rule',
    resourceId: id,
    before: { roomId, orderNum: deleted.orderNum, content: deleted.content },
    ip: ip ?? null,
    userAgent: userAgent ?? null,
  });
}
