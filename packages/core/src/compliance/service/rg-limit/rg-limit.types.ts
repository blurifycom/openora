import { DrizzleService } from '@openora/core/server';
import { userLimit } from '../../schema/index.js';

export type Db = DrizzleService['db'];

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export type LimitRow = typeof userLimit.$inferSelect;

export type ResolvedLimitRow = Omit<LimitRow, 'currency'> & { currency: string };
