import { oc } from '@orpc/contract';
import * as z from 'zod';
import { UuidSchema, TimestampSchema } from '@openora/core/contracts';
import {
  CHAT_ROOM_ROLES,
  CHAT_ROOM_ASSIGNABLE_ROLES,
  JOIN_CODE_INPUT_MAX_LENGTH,
  CHAT_ROOM_INVITE_STATUSES,
  CHAT_ROOM_INVITE_CANDIDATE_STATUSES,
  CHAT_ROOM_INVITE_LOOKUP_STATUSES,
  ROOM_INVITE_SEARCH_MIN_LENGTH,
  ROOM_INVITE_SEARCH_MAX_LENGTH,
  ROOM_INVITE_CANDIDATE_LIMIT_MAX,
  ROOM_INVITE_STATUS_LOOKUP_MAX,
} from './constants.js';
import { ChatRoomSchema, RoomIdInput, RoomUserInput } from './shared.js';

export const ChatRoomRoleSchema = z.enum(CHAT_ROOM_ROLES);

export type ChatRoomRole = z.infer<typeof ChatRoomRoleSchema>;

export const ChatRoomAssignableRoleSchema = z.enum(CHAT_ROOM_ASSIGNABLE_ROLES);

export type ChatRoomAssignableRole = z.infer<typeof ChatRoomAssignableRoleSchema>;

export const ChatRoomMemberSchema = z.object({
  userId: UuidSchema,
  role: ChatRoomRoleSchema,
  joinedAt: TimestampSchema,
  username: z.string().nullable(),
  isDeletedAccount: z.boolean(),
});

export type ChatRoomMember = z.infer<typeof ChatRoomMemberSchema>;

export const ChatMemberRoleChangedSignalSchema = z.object({
  roomId: UuidSchema,
  userId: UuidSchema,
  role: ChatRoomRoleSchema,
});

export type ChatMemberRoleChangedSignal = z.infer<typeof ChatMemberRoleChangedSignalSchema>;

export const ChatMemberJoinedSignalSchema = z.object({ roomId: UuidSchema, userId: UuidSchema });

export type ChatMemberJoinedSignal = z.infer<typeof ChatMemberJoinedSignalSchema>;

export const ChatRoomAccessStatusSchema = z.enum(['all', 'member', 'owner']);

export type ChatRoomAccessStatus = z.infer<typeof ChatRoomAccessStatusSchema>;

export const ChatRoomUserSchema = z.object({
  userId: UuidSchema,
  username: z.string().nullable(),
  role: ChatRoomRoleSchema,
  joinedAt: TimestampSchema,
  blocked: z.boolean(),
  banId: UuidSchema.nullable(),
  banExpiresAt: TimestampSchema.nullable(),
  isDeletedAccount: z.boolean(),
});

export type ChatRoomUser = z.infer<typeof ChatRoomUserSchema>;

export const ChatOnlineCountSchema = z.object({ count: z.number().int().min(0) });

const ChatJoinCodeSchema = z.string().trim().min(1).max(JOIN_CODE_INPUT_MAX_LENGTH);

export const ChatRoomInviteStatusSchema = z.enum(CHAT_ROOM_INVITE_STATUSES);

export type ChatRoomInviteStatus = z.infer<typeof ChatRoomInviteStatusSchema>;

export const ChatRoomInviteCandidateStatusSchema = z.enum(CHAT_ROOM_INVITE_CANDIDATE_STATUSES);

export type ChatRoomInviteCandidateStatus = z.infer<typeof ChatRoomInviteCandidateStatusSchema>;

export const ChatRoomInviteLookupStatusSchema = z.enum(CHAT_ROOM_INVITE_LOOKUP_STATUSES);

export type ChatRoomInviteLookupStatus = z.infer<typeof ChatRoomInviteLookupStatusSchema>;

export const ChatRoomInviteSchema = z.object({
  id: UuidSchema,
  roomId: UuidSchema,
  inviterId: UuidSchema,
  inviteeId: UuidSchema,
  status: ChatRoomInviteStatusSchema,
  createdAt: TimestampSchema,
  respondedAt: TimestampSchema.nullable(),
});

export type ChatRoomInvite = z.infer<typeof ChatRoomInviteSchema>;

export const ChatRoomInviteCandidateSchema = z.object({
  userId: UuidSchema,
  username: z.string(),
  avatarUrl: z.string().nullable(),
  inviteStatus: ChatRoomInviteCandidateStatusSchema,
});

export type ChatRoomInviteCandidate = z.infer<typeof ChatRoomInviteCandidateSchema>;

export const ChatRoomInviteLookupSchema = z.object({
  userId: UuidSchema,
  inviteStatus: ChatRoomInviteLookupStatusSchema,
});

export type ChatRoomInviteLookup = z.infer<typeof ChatRoomInviteLookupSchema>;

export const MyChatRoomInviteSchema = z.object({
  id: UuidSchema,
  roomId: UuidSchema,
  roomName: z.string(),
  inviterId: UuidSchema,
  inviterUsername: z.string().nullable(),
  createdAt: TimestampSchema,
});

export type MyChatRoomInvite = z.infer<typeof MyChatRoomInviteSchema>;

export const SearchRoomInviteCandidatesInputSchema = z.object({
  roomId: UuidSchema,
  q: z.string().trim().min(ROOM_INVITE_SEARCH_MIN_LENGTH).max(ROOM_INVITE_SEARCH_MAX_LENGTH),
  limit: z.coerce.number().int().min(1).max(ROOM_INVITE_CANDIDATE_LIMIT_MAX).default(20),
});

export const GetRoomInviteStatusesInputSchema = z.object({
  roomId: UuidSchema,
  userIds: z.array(UuidSchema).min(1).max(ROOM_INVITE_STATUS_LOOKUP_MAX),
});

const RoomInviteIdInput = z.object({ inviteId: UuidSchema });

export const membershipContract = {
  getOnlineCount: oc
    .route({ method: 'GET', path: '/chat/online-count' })
    .input(z.object({ roomId: UuidSchema.nullable().optional() }))
    .output(ChatOnlineCountSchema),

  joinRoom: oc
    .route({ method: 'POST', path: '/chat/rooms/join' })
    .input(z.object({ joinCode: ChatJoinCodeSchema }))
    .output(ChatRoomSchema),

  joinPublicRoom: oc
    .route({ method: 'POST', path: '/chat/rooms/{roomId}/join' })
    .input(RoomIdInput)
    .output(ChatRoomSchema),

  adminJoinRoom: oc
    .route({ method: 'POST', path: '/backoffice/chat/rooms/{roomId}/join' })
    .input(RoomIdInput)
    .output(ChatRoomSchema),

  leaveRoom: oc
    .route({ method: 'POST', path: '/chat/rooms/{roomId}/leave' })
    .input(RoomIdInput)
    .output(z.object({ success: z.literal(true) })),

  inviteToRoom: oc
    .route({ method: 'POST', path: '/chat/rooms/{roomId}/invites' })
    .input(RoomUserInput)
    .output(ChatRoomInviteSchema),

  searchRoomInviteCandidates: oc
    .route({ method: 'GET', path: '/chat/rooms/{roomId}/invite-candidates' })
    .input(SearchRoomInviteCandidatesInputSchema)
    .output(z.array(ChatRoomInviteCandidateSchema)),

  getRoomInviteStatuses: oc
    .route({ method: 'POST', path: '/chat/rooms/{roomId}/invite-statuses' })
    .input(GetRoomInviteStatusesInputSchema)
    .output(z.array(ChatRoomInviteLookupSchema)),

  listMyRoomInvites: oc
    .route({ method: 'GET', path: '/chat/invites' })
    .output(z.array(MyChatRoomInviteSchema)),

  acceptRoomInvite: oc
    .route({ method: 'POST', path: '/chat/invites/{inviteId}/accept' })
    .input(RoomInviteIdInput)
    .output(ChatRoomSchema),

  declineRoomInvite: oc
    .route({ method: 'POST', path: '/chat/invites/{inviteId}/decline' })
    .input(RoomInviteIdInput)
    .output(z.object({ success: z.literal(true) })),

  listRoomUsers: oc
    .route({ method: 'GET', path: '/chat/rooms/{roomId}/users' })
    .input(z.object({ roomId: UuidSchema, status: ChatRoomAccessStatusSchema.default('all') }))
    .output(z.array(ChatRoomUserSchema)),

  removeMember: oc
    .route({ method: 'POST', path: '/chat/rooms/{roomId}/remove' })
    .input(RoomUserInput)
    .output(z.object({ success: z.literal(true) })),

  setMemberRole: oc
    .route({ method: 'POST', path: '/chat/rooms/{roomId}/members/{userId}/role' })
    .input(RoomUserInput.extend({ role: ChatRoomAssignableRoleSchema }))
    .output(z.object({ success: z.literal(true) })),

  listRoomMembers: oc
    .route({ method: 'GET', path: '/chat/rooms/{roomId}/members' })
    .input(RoomIdInput)
    .output(z.array(ChatRoomMemberSchema)),
};
