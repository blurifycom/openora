import type { AuditWritePort } from '@openora/core/contracts';
import type { DrizzleService } from '@openora/core/server';

export type ConfigDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
};
