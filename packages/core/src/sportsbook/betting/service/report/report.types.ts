import type { IdentityReader } from '@openora/core/contracts';
import type { DrizzleService } from '@openora/core/server';

export type TurnoverDeps = {
  drizzle: DrizzleService;
  identity: IdentityReader;
};
