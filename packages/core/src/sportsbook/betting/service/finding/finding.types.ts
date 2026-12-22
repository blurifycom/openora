import type { DrizzleService } from '@openora/core/server';
import type { AlignDeps } from '../bet/bet.types.js';
import type { ConfigDeps } from '../config/config.types.js';

import type { AuditWritePort } from '@openora/core/contracts';

export type FindingDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
};

export type ReconcileSummary = { reservesChecked: number; overdueFiled: number };

export type ReconcileDeps = {
  drizzle: DrizzleService;
  config: ConfigDeps;
  align: AlignDeps;
};
