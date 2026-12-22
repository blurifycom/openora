import { type Uuid, chatChannel } from '@openora/core/contracts';
import {
  CHAT_MEMBER_JOINED_SIGNAL,
  CHAT_MEMBER_ROLE_CHANGED_SIGNAL,
} from '../../contract/constants.js';
import type {
  ChatMemberJoinedSignal,
  ChatRoomRole,
  ChatMemberRoleChangedSignal,
} from '../../contract/index.js';
import { chatLogger } from '../shared/chat-logger.js';
import type { MembershipDeps } from '../shared/deps.js';

export async function signalMemberJoined(deps: MembershipDeps, roomId: Uuid, userId: Uuid) {
  const payload: ChatMemberJoinedSignal = { roomId, userId };
  try {
    await deps.transport?.signal?.(chatChannel(roomId), CHAT_MEMBER_JOINED_SIGNAL, payload);
  } catch (err: unknown) {
    chatLogger.error({ err, roomId, userId }, 'chat member-joined signal failed');
  }
}

export async function signalRoleChange(
  deps: MembershipDeps,
  roomId: Uuid,
  userId: Uuid,
  role: ChatRoomRole,
) {
  const payload: ChatMemberRoleChangedSignal = { roomId, userId, role };
  try {
    await deps.transport?.signal?.(chatChannel(roomId), CHAT_MEMBER_ROLE_CHANGED_SIGNAL, payload);
  } catch (err: unknown) {
    chatLogger.error({ err, roomId, userId }, 'chat role-change signal failed');
  }
}
