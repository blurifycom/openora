import type { IdentityReader } from '@openora/core/contracts';
import { DrizzleService } from '@openora/core/server';

export type AuditDeps = {
  drizzle: DrizzleService;
  identityReader: IdentityReader;
  auditDrizzle: DrizzleService;
};
