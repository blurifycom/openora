import { ORPCError } from '@orpc/server';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { withAdvisoryXactLocks, type DrizzleTx } from '@openora/core/server';
import {
  ChatContextSendDecisionSchema,
  ChatTransferCheckInputSchema,
  GLOBAL_CHAT_ROOM_ID,
  chatBlockLockKey,
  type ChatContextSendPolicy,
  type ChatRoomAccess,
  type ChatTransferCheckInput,
  type ChatTransferRefusal,
  type ChatTransferVerdict,
  type Uuid,
} from '@openora/core/contracts';
import { chatRoom, chatUserBlock } from '@openora/core/engagement/schema/chat';
import { chatCommandConfig } from '../schema/index.js';

const refuse = (refusal: ChatTransferRefusal): ChatTransferVerdict => ({ allowed: false, refusal });

type ChatTransferCheckServiceDeps = {
  roomAccess: ChatRoomAccess;
  contextSendPolicy: ChatContextSendPolicy;
};

async function check(
  deps: ChatTransferCheckServiceDeps,
  transaction: unknown,
  rawInput: ChatTransferCheckInput,
): Promise<ChatTransferVerdict> {
  if (typeof transaction !== 'object' || transaction === null || !('rollback' in transaction)) {
    throw new Error('CHAT_TRANSFER_CHECK needs the caller transaction to hold its block locks');
  }
  const tx = transaction as DrizzleTx;
  const input = ChatTransferCheckInputSchema.parse(rawInput);
  const [room] = await tx
    .select({
      id: chatRoom.id,
      slug: chatRoom.slug,
      kind: chatRoom.kind,
      contextRef: chatRoom.contextRef,
    })
    .from(chatRoom)
    .where(
      and(
        input.roomId === null
          ? eq(chatRoom.slug, GLOBAL_CHAT_ROOM_ID)
          : eq(chatRoom.id, input.roomId),
        isNull(chatRoom.deletedAt),
      ),
    )
    .limit(1);
  if (!room) {
    return refuse('room_not_found');
  }
  const accessRefusal = await roomAccessRefusal(deps, tx, room.id, input.actorId);
  if (accessRefusal) {
    return refuse(accessRefusal);
  }

  const [command] = await tx
    .select({
      enabled: chatCommandConfig.enabled,
      config: chatCommandConfig.config,
      hasStoredConfig: sql<boolean>`${chatCommandConfig.config} is not null`,
    })
    .from(chatCommandConfig)
    .where(eq(chatCommandConfig.key, input.command))
    .limit(1);
  if (!command?.enabled) {
    return refuse('command_disabled');
  }
  if (command.hasStoredConfig && command.config === null) {
    return refuse('command_disabled');
  }

  const contextRef = room.kind === 'context' ? room.contextRef : null;
  if (contextRef !== null) {
    const decision = ChatContextSendDecisionSchema.parse(
      await deps.contextSendPolicy.check({
        userId: input.actorId,
        roomId: room.id,
        contextRef,
        tx,
      }),
    );
    if (!decision.allowed) {
      return {
        allowed: false,
        refusal: 'context_send_denied',
        policyReason: decision.reason,
        contextRef,
      };
    }
  }

  return {
    allowed: true,
    canonicalRoomId: room.slug === GLOBAL_CHAT_ROOM_ID ? null : room.id,
    contextRef,
    blockedIds: await blockedCounterparts(tx, input),
    commandConfig: command.config ?? {},
  };
}

async function roomAccessRefusal(
  deps: ChatTransferCheckServiceDeps,
  tx: DrizzleTx,
  roomId: Uuid,
  actorId: Uuid,
) {
  try {
    await deps.roomAccess.verifyRoomAccess(roomId, actorId, tx);
    return null;
  } catch (error) {
    if (error instanceof ORPCError && error.code === 'NOT_FOUND') {
      return 'room_not_found' as const;
    }
    if (error instanceof ORPCError && error.code === 'FORBIDDEN') {
      return 'room_access_denied' as const;
    }
    throw error;
  }
}

async function blockedCounterparts(tx: DrizzleTx, input: ChatTransferCheckInput) {
  const { actorId } = input;
  const counterpartIds = [...new Set(input.counterpartIds)].filter((id) => id !== actorId);
  if (counterpartIds.length === 0) {
    return [];
  }
  const rows = await withAdvisoryXactLocks(
    tx,
    counterpartIds.flatMap((id) => [chatBlockLockKey(actorId, id), chatBlockLockKey(id, actorId)]),
    () =>
      tx
        .select({ blockerId: chatUserBlock.blockerId, blockedId: chatUserBlock.blockedId })
        .from(chatUserBlock)
        .where(
          and(
            isNull(chatUserBlock.removedAt),
            or(
              and(
                eq(chatUserBlock.blockerId, actorId),
                inArray(chatUserBlock.blockedId, counterpartIds),
              ),
              and(
                inArray(chatUserBlock.blockerId, counterpartIds),
                eq(chatUserBlock.blockedId, actorId),
              ),
            ),
          ),
        ),
    'shared',
  );
  const blocked = new Set(
    rows.map((row) => (row.blockerId === actorId ? row.blockedId : row.blockerId)),
  );
  return counterpartIds.filter((id) => blocked.has(id));
}

export function createChatTransferCheckService(deps: ChatTransferCheckServiceDeps) {
  return {
    check: (transaction: unknown, rawInput: ChatTransferCheckInput) =>
      check(deps, transaction, rawInput),
  };
}

export type ChatTransferCheckService = ReturnType<typeof createChatTransferCheckService>;
