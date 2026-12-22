import type { User } from '@openora/core/contracts';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';

export type Db = DrizzleDb | DrizzleTx;

export type Page = { after: User['id'] | null; limit: number };
