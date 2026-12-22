import type {
  IdentityReader,
  McpTokenRevocation,
  SessionLimitClockPort,
} from '@openora/core/contracts';
import { DrizzleService, type EventBus } from '@openora/core/server';

export type SessionDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  identityReader: IdentityReader;
  mcpTokens?: McpTokenRevocation | undefined;
  sessionLimitClock?: SessionLimitClockPort | undefined;
};
