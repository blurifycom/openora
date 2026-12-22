import type { User } from '@openora/core/contracts';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';

export type RgProjectionDb = DrizzleDb | DrizzleTx;

export type RgLimitsPageRequest = { after: User['id'] | null; limit: number };
