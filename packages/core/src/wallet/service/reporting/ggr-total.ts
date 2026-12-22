import { sql } from 'drizzle-orm';
import { walletTransaction } from '../../schema/index.js';

export const COMPLETED_STATUS = 'completed';
export const GGR_TYPES = ['bet', 'bet_reversal', 'win', 'win_reversal'] as const;
const FEE_TYPES = ['fee', 'fee_refund'] as const;
export const SUMMARY_TYPES = [
  'deposit',
  'withdrawal',
  'bonus',
  ...GGR_TYPES,
  ...FEE_TYPES,
] as const;

export const sumOfType = (type: (typeof SUMMARY_TYPES)[number]) =>
  sql`coalesce(sum(${walletTransaction.amount}) filter (where ${walletTransaction.type} = ${type}), 0)`;

export const GGR_TOTAL = sql`${sumOfType('bet')} - ${sumOfType('bet_reversal')} - ${sumOfType('win')} + ${sumOfType('win_reversal')}`;
