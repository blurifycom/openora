import { sql } from 'drizzle-orm';
import { pgTable, uuid, timestamp, uniqueIndex, index, boolean } from 'drizzle-orm/pg-core';
import { chatRoom } from './room.js';
import { chatRoomRole, chatRoomInviteStatus } from './shared.js';

export const chatRoomMember = pgTable(
  'chat_room_member',
  {
    id: uuid().primaryKey().defaultRandom(),
    roomId: uuid()
      .notNull()
      .references(() => chatRoom.id, { onDelete: 'cascade' }),
    userId: uuid().notNull(),
    role: chatRoomRole().notNull().default('member'),
    roleAssignedAt: timestamp({ withTimezone: true }),
    accountClosedAt: timestamp({ withTimezone: true }),
    joinedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('chat_room_member_room_user_key').on(t.roomId, t.userId),
    index('chat_room_member_user_idx').on(t.userId),
  ],
);

export const chatRoomInvite = pgTable(
  'chat_room_invite',
  {
    id: uuid().primaryKey().defaultRandom(),
    roomId: uuid()
      .notNull()
      .references(() => chatRoom.id, { onDelete: 'cascade' }),
    inviterId: uuid().notNull(),
    inviteeId: uuid().notNull(),
    status: chatRoomInviteStatus().notNull().default('pending'),
    withheld: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    respondedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('chat_room_invite_pending_room_invitee_key')
      .on(t.roomId, t.inviteeId)
      .where(sql`${t.status} = 'pending'`),
    index('chat_room_invite_invitee_status_idx').on(t.inviteeId, t.status),
    index('chat_room_invite_inviter_pending_idx')
      .on(t.inviterId)
      .where(sql`${t.status} = 'pending'`),
    index('chat_room_invite_room_idx').on(t.roomId),
  ],
);

export type ChatRoomMember = typeof chatRoomMember.$inferSelect;

export type ChatRoomInvite = typeof chatRoomInvite.$inferSelect;
