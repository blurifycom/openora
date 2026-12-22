import type { SportsbookLedgerApplied } from '@openora/core/contracts';
import type { SportsbookBetRow } from '../../schema/index.js';

export function applied(bet: SportsbookBetRow, balance: string): SportsbookLedgerApplied {
  return {
    status: 'applied',
    betId: bet.id,
    betStatus: bet.status,
    betVersion: bet.version,
    balance,
    currency: bet.currency,
  };
}
