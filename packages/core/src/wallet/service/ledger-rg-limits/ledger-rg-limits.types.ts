import type {
  RgLimitsSnapshot,
  RgLimitDecision,
  LimitType,
  LimitPeriod,
  User,
} from '@openora/core/contracts';
import { ledgerUserLimit, ledgerSessionLimit } from '../../schema/index.js';

export type GatedType = RgLimitsSnapshot['limits'][number]['type'];

export type RgLimitRow = typeof ledgerUserLimit.$inferSelect;

export type LedgerSessionLimitRow = typeof ledgerSessionLimit.$inferSelect;

export type Refusal = Extract<RgLimitDecision, { allowed: false }>;

export type SpendWindow = { type: LimitType; period: LimitPeriod; from: Date };

export type WindowTotals = { currency: string; totals: string[] };

export type CurrencyTotal = { currency: string; total: string };

export type StakeCheck = {
  userId: User['id'];
  types: readonly GatedType[];
  stake: CurrencyTotal;
  withSession?: boolean;
};
