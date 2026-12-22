import type { AccountReader } from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import { type EventBus, mapConcurrent } from '@openora/core/server';
import type { ChatRoom, ChatMessage } from '../../contract/index.js';
import { verifyRoomAccess } from '../access/verify-room-access.js';
import { isBlocked, isIgnored } from '../relation/excluded-sender-ids-for.js';
import { chatLogger } from '../shared/chat-logger.js';
import type { ChatDeps } from '../shared/deps.js';
import {
  ChatRoomNotMemberError,
  ChatPlayerBannedError,
  ChatRoomNotFoundError,
} from '../shared/shared.errors.js';

const MENTION_USERNAME_PATTERN = /(?<![\w.])@([a-zA-Z0-9_]{2,32})/g;

const MAX_MENTIONS_PER_MESSAGE = 20;

const MENTION_RESOLVE_CONCURRENCY = 5;

export function parseMentionedUsernames(content: string): string[] {
  const usernames = new Set<string>();
  for (const match of content.matchAll(MENTION_USERNAME_PATTERN)) {
    const username = match[1];
    if (username) {
      usernames.add(username.toLowerCase());
    }
    if (usernames.size >= MAX_MENTIONS_PER_MESSAGE) {
      break;
    }
  }
  return [...usernames];
}

export function emitMentions({
  events,
  accounts,
  isMentionSuppressed,
  content,
  byUserId,
  byUsername,
  roomId,
  messageId,
}: {
  events: EventBus;
  accounts: AccountReader;
  isMentionSuppressed: (mentionedUserId: User['id']) => Promise<boolean>;
  content: string;
  byUserId: User['id'];
  byUsername: string;
  roomId: ChatRoom['id'] | null;
  messageId: ChatMessage['id'];
}): void {
  const usernames = parseMentionedUsernames(content);
  if (usernames.length === 0) {
    return;
  }
  void mapConcurrent(usernames, MENTION_RESOLVE_CONCURRENCY, async (username) => {
    const summary = await accounts.findPlayerByUsername(username).catch((err: unknown) => {
      chatLogger.error({ err, username, messageId }, 'chat mention lookup failed');
      return null;
    });
    if (!summary || summary.userId === byUserId) {
      return;
    }
    const mentionedUserId = summary.userId;
    const suppressed = await isMentionSuppressed(mentionedUserId).catch((err: unknown) => {
      chatLogger.error(
        { err, mentionedUserId, messageId },
        'chat mention eligibility check failed',
      );
      return true;
    });
    if (suppressed) {
      return;
    }
    events.emit('chat.user.mentioned', {
      mentionedUserId,
      byUserId,
      byUsername,
      roomId,
      messageId,
    });
  }).catch((err: unknown) => {
    chatLogger.error({ err, messageId }, 'chat mention resolution failed');
  });
}

export async function isMentionMuted(
  deps: ChatDeps,
  mentionedUserId: User['id'],
  senderId: User['id'],
  roomId: ChatRoom['id'] | null,
) {
  const [blocked, ignored] = await Promise.all([
    isBlocked(deps.drizzle.db, mentionedUserId, senderId),
    isIgnored(deps, mentionedUserId, senderId),
  ]);
  if (blocked || ignored) {
    return true;
  }
  if (roomId === null) {
    return false;
  }
  return verifyRoomAccess(deps, roomId, mentionedUserId).then(
    () => false,
    (err: unknown) => {
      if (
        err instanceof ChatRoomNotMemberError ||
        err instanceof ChatPlayerBannedError ||
        err instanceof ChatRoomNotFoundError
      ) {
        return true;
      }
      throw err;
    },
  );
}
