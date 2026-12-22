import { and, eq } from 'drizzle-orm';
import type { ClientMeta } from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import { type DrizzleTx, findOneOrThrow } from '@openora/core/server';
import type { ChatRoom, ChatRoomRule, UpdateRoomRuleInput } from '../../contract/index.js';
import { chatRoomRule } from '../../schema/index.js';
import { assertRoomModerator } from '../moderation/assert-room-moderator.js';
import type { ChatDeps } from '../shared/deps.js';
import { adminRoomWrite } from './admin-room-write.js';
import { ChatRoomRuleNotFoundError } from './room.errors.js';
import { toRule } from './room.mappers.js';
import type { ChatAuditActorType } from './room.types.js';

export async function updateRoomRule(
  deps: ChatDeps,
  {
    roomId,
    id,
    actorId,
    orderNum,
    content,
    ip,
    userAgent,
  }: {
    roomId: ChatRoom['id'];
    id: ChatRoomRule['id'];
    actorId: User['id'];
    orderNum?: number;
    content?: string;
  } & ClientMeta,
) {
  await assertRoomModerator(deps.drizzle.db, roomId, actorId);
  const updated = await deps.drizzle.db.transaction((tx) =>
    patchRoomRule(deps, tx, {
      roomId,
      id,
      actorId,
      actorType: 'player',
      orderNum,
      content,
      ip,
      userAgent,
    }),
  );
  return toRule(updated);
}

export async function adminUpdateRoomRule(
  deps: ChatDeps,
  input: UpdateRoomRuleInput & { actorId: User['id'] } & ClientMeta,
) {
  const updated = await adminRoomWrite(deps, input.roomId, (tx) =>
    patchRoomRule(deps, tx, { ...input, actorType: 'admin' }),
  );
  return toRule(updated);
}

async function patchRoomRule(
  deps: ChatDeps,
  tx: DrizzleTx,
  {
    roomId,
    id,
    actorId,
    actorType,
    orderNum,
    content,
    ip,
    userAgent,
  }: UpdateRoomRuleInput & {
    actorId: User['id'];
    actorType: ChatAuditActorType;
  } & ClientMeta,
) {
  const patch: Partial<typeof chatRoomRule.$inferInsert> = { updatedAt: new Date() };
  if (orderNum !== undefined) {
    patch.orderNum = orderNum;
  }
  if (content !== undefined) {
    patch.content = content;
  }
  const before = findOneOrThrow(
    await tx
      .select()
      .from(chatRoomRule)
      .where(and(eq(chatRoomRule.id, id), eq(chatRoomRule.roomId, roomId)))
      .for('update'),
    new ChatRoomRuleNotFoundError(id),
  );
  const [after] = await tx
    .update(chatRoomRule)
    .set(patch)
    .where(eq(chatRoomRule.id, id))
    .returning();
  if (after.orderNum === before.orderNum && after.content === before.content) {
    return after;
  }
  await deps.audit.recordInTransaction(tx, {
    actorId,
    actorType,
    action: 'chat.room.rule.updated',
    resourceType: 'chat_room_rule',
    resourceId: id,
    before: { roomId, orderNum: before.orderNum, content: before.content },
    after: { roomId, orderNum: after.orderNum, content: after.content },
    ip: ip ?? null,
    userAgent: userAgent ?? null,
  });
  return after;
}
