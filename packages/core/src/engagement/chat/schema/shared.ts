import { pgEnum } from 'drizzle-orm/pg-core';
import { CHAT_MESSAGE_TYPES } from '@openora/core/contracts';
import {
  CHAT_ROOM_ROLES,
  CHAT_ROOM_CATEGORIES,
  CHAT_ROOM_KINDS,
  CHAT_MODERATION_SCOPE_VALUES,
  CHAT_ROOM_INVITE_STATUSES,
} from '../contract/index.js';

export const chatRoomRole = pgEnum('chat_room_role', CHAT_ROOM_ROLES);

export const chatRoomCategory = pgEnum('chat_room_category', CHAT_ROOM_CATEGORIES);

export const chatRoomKind = pgEnum('chat_room_kind', CHAT_ROOM_KINDS);

export const chatMessageType = pgEnum('chat_message_type', CHAT_MESSAGE_TYPES);

export const chatModerationScope = pgEnum('chat_moderation_scope', CHAT_MODERATION_SCOPE_VALUES);

export const chatRoomInviteStatus = pgEnum('chat_room_invite_status', CHAT_ROOM_INVITE_STATUSES);
