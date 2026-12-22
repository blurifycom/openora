import { type DrizzleService, EventBus } from '@openora/core/server';

import type { PlayEligibilityPort, AuditWritePort } from '@openora/core/contracts';

export type TagDeps = {
  drizzle: DrizzleService;
  event: EventBus;
  playEligibility: PlayEligibilityPort;
  audit: AuditWritePort;
};

export type TagRuleDeps = {
  drizzle: DrizzleService;
  events: EventBus;
};

export type SegmentCountsDeps = {
  drizzle: DrizzleService;
};
