import type { AuditWritePort, IdentityReader } from '@openora/core/contracts';
import type { DrizzleService, EventBus } from '@openora/core/server';
import { sportsbookPlayerRestriction } from '../../schema/index.js';
import type { SportsbookSessionDeps } from '../session/session.types.js';

export type RestrictionRow = typeof sportsbookPlayerRestriction.$inferSelect;

export type RestrictionDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  audit: AuditWritePort;
  identity: IdentityReader;
  sessions: SportsbookSessionDeps;
};
