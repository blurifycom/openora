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

export type ChatDeps = ChatServiceDependencies & {
  identityReader: Pick<IdentityReader, 'getPlayerIdByUserIdSafe'>;
};

export function createChatDeps(deps: ChatServiceDependencies): ChatDeps {
  return { ...deps, identityReader: playerIdsOf(deps.accounts, chatLogger) };
}

export type MembershipDeps = Pick<
  ChatDeps,
  'drizzle' | 'events' | 'audit' | 'transport' | 'accounts' | 'identityReader'
>;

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
