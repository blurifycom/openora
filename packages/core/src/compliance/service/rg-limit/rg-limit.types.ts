import type { UserLimit } from '../../schema/index.js';

export type ResolvedLimitRow = Omit<UserLimit, 'currency'> & { currency: string };
