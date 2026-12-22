import {
  type AuditWritePort,
  type RealtimeTransport,
  type AccountReader,
  type IdentityReader,
  playerIdsOf,
  type ChatModeration,
  type SocialCommands,
  type ChatContextSendPolicy,
} from '@openora/core/contracts';
import { DrizzleService, type EventBus } from '@openora/core/server';
import { chatLogger } from './chat-logger.js';

type ChatServiceDependencies = {
  drizzle: DrizzleService;
  events: EventBus;
  transport: RealtimeTransport;
  accounts: AccountReader;
  audit: AuditWritePort;
  moderation: ChatModeration;
  allowedAttachmentHosts: readonly string[];
  profanityFilter: boolean;
  socialCommands?: SocialCommands;
  contextSendPolicy: ChatContextSendPolicy;
};

export type ChatDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  transport: RealtimeTransport;
  accounts: AccountReader;
  audit: AuditWritePort;
  moderation: ChatModeration;
  identityReader: Pick<IdentityReader, 'getPlayerIdByUserIdSafe'>;
  allowedAttachmentHosts: readonly string[];
  profanityFilter: boolean;
  socialCommands?: SocialCommands;
  contextSendPolicy: ChatContextSendPolicy;
};

export function createChatDeps({
  drizzle,
  events,
  transport,
  accounts,
  audit,
  moderation,
  allowedAttachmentHosts,
  profanityFilter,
  socialCommands,
  contextSendPolicy,
}: ChatServiceDependencies): ChatDeps {
  return {
    drizzle,
    events,
    transport,
    accounts,
    audit,
    moderation,
    identityReader: playerIdsOf(accounts, chatLogger),
    allowedAttachmentHosts,
    profanityFilter,
    socialCommands,
    contextSendPolicy,
  };
}

export type MembershipDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  audit: AuditWritePort;
  transport: RealtimeTransport;
  accounts: AccountReader;
  identityReader: Pick<IdentityReader, 'getPlayerIdByUserIdSafe'>;
};

export function createMembershipDeps(
  drizzle: DrizzleService,
  events: EventBus,
  audit: AuditWritePort,
  transport: RealtimeTransport,
  accounts: AccountReader,
): MembershipDeps {
  return {
    drizzle,
    events,
    audit,
    transport,
    accounts,
    identityReader: playerIdsOf(accounts, chatLogger),
  };
}
