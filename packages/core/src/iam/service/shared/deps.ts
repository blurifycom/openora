import type {
  User,
  ClientMeta,
  MailDispatchPort,
  IdentityReader,
  SessionCommands,
  UserCommands,
  RateLimiterAdapter,
  RateLimitKey,
} from '@openora/core/contracts';
import { DrizzleService, type EventBus } from '@openora/core/server';
import type { McpTokenDeps } from '../mcp-token/mcp-token-deps.js';

export type Caller = { userId: User['id']; role: string } & ClientMeta;

export type IamDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  mailDispatch: MailDispatchPort;
  identityReader: IdentityReader;
  mcpTokens: McpTokenDeps;
  sessionCommands?: SessionCommands | undefined;
  userCommands: UserCommands;
  rateLimiter?: RateLimiterAdapter<RateLimitKey> | undefined;
};
