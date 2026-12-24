import type { WalletTransaction } from '../../schema/index.js';

const UNCREDITED_STATUSES: ReadonlySet<WalletTransaction['status']> = new Set([
  'pending',
  'failed',
]);

export const isUncredited = ({ status }: Pick<WalletTransaction, 'status'>): boolean =>
  UNCREDITED_STATUSES.has(status);
