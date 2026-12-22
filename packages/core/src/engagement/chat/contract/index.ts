import { membershipContract } from './membership.js';
import { messageContract } from './message.js';
import { moderationContract } from './moderation.js';
import { relationContract } from './relation.js';
import { roomContract } from './room.js';
import { streamContract } from './stream.js';

export * from './constants.js';
export {
  CHAT_MODERATION_SCOPES,
  CHAT_MODERATION_SCOPE_VALUES,
  ChatModerationScopeSchema,
  ChatModerationEntrySchema,
  ChatCooldownEntrySchema,
} from '@openora/core/contracts';
export {
  AdminRoomSortByValues,
  AdminRoomSortBySchema,
  type AdminRoomSortBy,
  ModeratedRoomSortBySchema,
  type ModeratedRoomSortBy,
  ChatRoomSlugSchema,
  AdminChatRoomSchema,
  type AdminChatRoom,
  ChatRoomScheduledForDeletionSignalSchema,
  type ChatRoomScheduledForDeletionSignal,
  ChatRoomClosedSignalSchema,
  type ChatRoomClosedSignal,
  ChatRoomRuleSchema,
  type ChatRoomRule,
  ChatRoomConfigurationSchema,
  type ChatRoomConfiguration,
  type RoomRuleIdInput,
  type CreateRoomRuleInput,
  type UpdateRoomRuleInput,
  type RoomPostingConfigurationInput,
} from './room.js';
export {
  type SortOrder,
  CHAT_ROOM_CATEGORIES,
  ChatRoomCategorySchema,
  type ChatRoomCategory,
  ChatRoomSchema,
  type ChatRoom,
  ChatAvatarUrlSchema,
  ChatMessageSchema,
  type ChatMessage,
} from './shared.js';
export {
  MessageContentSchema,
  AdminChatMessageDetailSchema,
  type AdminChatMessageDetail,
  AdminChatMessageSchema,
  type AdminChatMessage,
  SendRoomMessageInputSchema,
  SendGlobalMessageInputSchema,
} from './message.js';
export {
  ChatRoomRoleSchema,
  type ChatRoomRole,
  ChatRoomAssignableRoleSchema,
  type ChatRoomAssignableRole,
  ChatRoomMemberSchema,
  type ChatRoomMember,
  ChatMemberRoleChangedSignalSchema,
  type ChatMemberRoleChangedSignal,
  ChatMemberJoinedSignalSchema,
  type ChatMemberJoinedSignal,
  ChatRoomAccessStatusSchema,
  type ChatRoomAccessStatus,
  ChatRoomUserSchema,
  type ChatRoomUser,
  ChatOnlineCountSchema,
  ChatRoomInviteStatusSchema,
  type ChatRoomInviteStatus,
  ChatRoomInviteCandidateStatusSchema,
  type ChatRoomInviteCandidateStatus,
  ChatRoomInviteLookupStatusSchema,
  type ChatRoomInviteLookupStatus,
  ChatRoomInviteSchema,
  type ChatRoomInvite,
  ChatRoomInviteCandidateSchema,
  type ChatRoomInviteCandidate,
  ChatRoomInviteLookupSchema,
  type ChatRoomInviteLookup,
  MyChatRoomInviteSchema,
  type MyChatRoomInvite,
  SearchRoomInviteCandidatesInputSchema,
  GetRoomInviteStatusesInputSchema,
} from './membership.js';
export {
  ChatSignalSchema,
  type ChatSignal,
  ChatRoomStreamEventSchema,
  type ChatRoomStreamEvent,
  ChatConnectionGrantSchema,
} from './stream.js';
export {
  ChatRoomBanSchema,
  ChatModerationResultSchema,
  type ChatModerationScope,
  ChatModerationRoomIdSchema,
  type ChatModerationRoomId,
  ChatPlatformBanSchema,
  ChatRoomRestrictionTypeSchema,
  type ChatRoomRestrictionType,
  ChatRoomRestrictionSourceSchema,
  type ChatRoomRestrictionSource,
  ChatRoomRestrictionSchema,
  type ChatRoomRestriction,
  AdminChatCooldownInputSchema,
  AdminLiftChatCooldownInputSchema,
  type ListRoomRestrictionsInput,
} from './moderation.js';
export {
  BlockedUserSchema,
  BLOCKED_USER_SORT_BY_VALUES,
  BlockedUserSortBySchema,
  type BlockedUserSortBy,
  IgnoredUserSchema,
  IGNORED_USER_SORT_BY_VALUES,
  IgnoredUserSortBySchema,
  type IgnoredUserSortBy,
  AdminBlockedUserSchema,
  AdminIgnoredUserSchema,
} from './relation.js';

export const chatContract = {
  ...membershipContract,
  ...messageContract,
  ...moderationContract,
  ...relationContract,
  ...roomContract,
  ...streamContract,
};
