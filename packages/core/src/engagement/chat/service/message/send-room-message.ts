import {
  type ChatAttachment,
  type ClientMeta,
  ChatContextSendDeniedError,
} from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import { sanitizeUrls, moderateContent } from '@openora/core/server';
import { UNKNOWN_PLAYER_USERNAME } from '../../contract/constants.js';
import type { ChatRoom } from '../../contract/index.js';
import { validateAttachment, roomReach } from '../../moderation/index.js';
import { emitAccessRefused } from '../access/emit-access-refused.js';
import { isGlobalRoom } from '../access/is-global-room.js';
import { verifyRoomAccess, assertNotBannedFromGlobalRoom } from '../access/verify-room-access.js';
import { chatLogger } from '../shared/chat-logger.js';
import type { ChatDeps } from '../shared/deps.js';
import { ChatRoomNotMemberError } from '../shared/shared.errors.js';
import { publishChatEvent } from '../stream/publish-chat-event.js';
import { emitMentions, isMentionMuted } from './emit-mentions.js';
import { insertUserMessage } from './insert-user-message.js';
import { ChatMessageBlockedError, ChatAttachmentRejectedError } from './message.errors.js';
import { roomSendSettings, sendThrottle } from './send-throttle.js';
import { toSentMessage } from './to-public-message.js';

export function gateContent(
  content: string,
  { profanityFilter = true }: { profanityFilter?: boolean } = {},
): string {
  if (!profanityFilter) {
    return sanitizeUrls(content);
  }
  const result = moderateContent(content);
  if (!result.ok) {
    throw new ChatMessageBlockedError();
  }
  return result.content;
}

function assertAttachmentAllowed(
  attachment: ChatAttachment | null,
  allowedHosts: readonly string[],
): void {
  if (!attachment) {
    return;
  }
  const result = validateAttachment(attachment, allowedHosts);
  if (!result.ok) {
    throw new ChatAttachmentRejectedError(result.reason);
  }
}

async function resolveAuthor(deps: ChatDeps, userId: User['id']) {
  const account = await deps.accounts
    .getAccounts([userId])
    .then((accounts) => accounts.get(userId))
    .catch((err: unknown) => {
      chatLogger.warn({ err, userId }, 'chat author profile unavailable');
      return undefined;
    });
  return {
    username: account?.username.trim() || UNKNOWN_PLAYER_USERNAME,
    avatarUrl: account?.avatarUrl ?? null,
  };
}

export async function sendRoomMessage(
  deps: ChatDeps,
  {
    userId,
    roomId,
    content,
    attachment = null,
    ip,
    userAgent,
  }: {
    userId: User['id'];
    roomId: ChatRoom['id'];
    content: string;
    attachment?: ChatAttachment | null;
  } & Partial<ClientMeta>,
) {
  const room = await verifyRoomAccess(deps, roomId, userId);
  if (isGlobalRoom(room)) {
    return postToGlobalRoom(deps, { userId, content, attachment });
  }
  const slowMode = await roomSendSettings(deps, roomId);
  await deps.moderation.assertCanSend(userId, roomId, room.isPublic);
  const throttle = await sendThrottle(deps, {
    userId,
    roomId: room.id,
    reach: roomReach(room),
    slowMode,
  });

  assertAttachmentAllowed(attachment, deps.allowedAttachmentHosts);
  const safeContent = gateContent(content, { profanityFilter: deps.profanityFilter });
  const author = await resolveAuthor(deps, userId);
  const record = await insertUserMessage(
    deps,
    { roomId, userId, username: author.username, content: safeContent, attachment },
    throttle,
    room,
  ).catch(async (err: unknown) => {
    if (err instanceof ChatRoomNotMemberError || err instanceof ChatContextSendDeniedError) {
      await emitAccessRefused(deps.accounts, deps.events, {
        actorId: userId,
        resource: 'chat.message',
        action: 'send',
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
    }
    throw err;
  });

  deps.events.emit('chat.message.sent', {
    messageId: record.id,
    roomId,
    userId,
  });

  const message = toSentMessage(record, author.avatarUrl);
  publishChatEvent(deps.transport, roomId, message);
  emitMentions({
    events: deps.events,
    accounts: deps.accounts,
    isMentionSuppressed: (mentionedUserId) => isMentionMuted(deps, mentionedUserId, userId, roomId),
    content: safeContent,
    byUserId: userId,
    byUsername: author.username,
    roomId,
    messageId: record.id,
  });
  return message;
}

export async function sendGlobalMessage(
  deps: ChatDeps,
  input: {
    userId: User['id'];
    content: string;
    attachment?: ChatAttachment | null;
  },
) {
  await assertNotBannedFromGlobalRoom(deps, input.userId);
  return postToGlobalRoom(deps, input);
}

async function postToGlobalRoom(
  deps: ChatDeps,
  {
    userId,
    content,
    attachment = null,
  }: {
    userId: User['id'];
    content: string;
    attachment?: ChatAttachment | null;
  },
) {
  const slowMode = await roomSendSettings(deps, null);
  await deps.moderation.assertCanSend(userId, null);
  const throttle = await sendThrottle(deps, { userId, roomId: null, reach: 'global', slowMode });
  assertAttachmentAllowed(attachment, deps.allowedAttachmentHosts);
  const safeContent = gateContent(content, { profanityFilter: deps.profanityFilter });
  const author = await resolveAuthor(deps, userId);
  const record = await insertUserMessage(
    deps,
    { roomId: null, userId, username: author.username, content: safeContent, attachment },
    throttle,
  );

  deps.events.emit('chat.message.sent', {
    messageId: record.id,
    roomId: null,
    userId,
  });

  const message = toSentMessage(record, author.avatarUrl);
  publishChatEvent(deps.transport, null, message);
  emitMentions({
    events: deps.events,
    accounts: deps.accounts,
    isMentionSuppressed: (mentionedUserId) => isMentionMuted(deps, mentionedUserId, userId, null),
    content: safeContent,
    byUserId: userId,
    byUsername: author.username,
    roomId: null,
    messageId: record.id,
  });
  return message;
}
