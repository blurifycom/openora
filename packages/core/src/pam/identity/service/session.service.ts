import type {
  IdentityReader,
  McpTokenRevocation,
  SessionLimitClockPort,
} from '@openora/core/contracts';
import { DrizzleService, type EventBus } from '@openora/core/server';

export type SessionServiceDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  identityReader: IdentityReader;
  mcpTokens?: McpTokenRevocation | undefined;
  sessionLimitClock?: SessionLimitClockPort | undefined;
};
