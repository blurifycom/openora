import type { SportsbookProviderBetStatus } from '@openora/core/contracts';
import { moneyEquals } from '@openora/core/server';
import type { SportsbookBetRow } from '../../schema/index.js';
import { alignTxId } from './align-tx-id.js';
import type { LedgerStep } from './bet.types.js';
import {
  defaultPromotionAmount,
  isValidPromotionAmount,
  isValidSettlement,
} from './is-valid-settlement.js';

type Alignment = { steps: LedgerStep[]; mismatch: boolean };

type Observed<S extends SportsbookProviderBetStatus['status']> = Extract<
  SportsbookProviderBetStatus,
  { status: S }
>;

const NONE: Alignment = { steps: [], mismatch: false };

const MISMATCH: Alignment = { steps: [], mismatch: true };

const betKey = (bet: SportsbookBetRow) => ({
  provider: bet.provider,
  providerBetId: bet.providerBetId,
});

const confirmStep = (bet: SportsbookBetRow): LedgerStep => ({
  kind: 'confirm',
  args: { ...betKey(bet), providerTxId: alignTxId(bet, bet.version, 'confirm') },
});

const cancelStep = (bet: SportsbookBetRow, reason: 'rejected' | 'discarded'): LedgerStep => ({
  kind: 'cancel',
  args: { ...betKey(bet), providerTxId: alignTxId(bet, bet.version, 'cancel'), reason },
});

const reopenStep = (bet: SportsbookBetRow): LedgerStep => ({
  kind: 'reopen',
  args: {
    ...betKey(bet),
    providerTxId: alignTxId(bet, bet.version, 'reopen'),
    expectedVersion: bet.version,
  },
});

function settleSteps(
  bet: SportsbookBetRow,
  observed: SportsbookProviderBetStatus,
  version: number,
): LedgerStep[] {
  if (observed.status !== 'settled') {
    return [];
  }
  return [
    {
      kind: 'settle',
      args: {
        ...betKey(bet),
        providerTxId: alignTxId(bet, version, 'settle'),
        result: observed.result,
        payout: observed.payout,
        promotionAmount: observed.promotionAmount,
        expectedVersion: version,
      },
    },
  ];
}

function isImpossibleSettlement(bet: SportsbookBetRow, observed: Observed<'settled'>): boolean {
  const { result, payout } = observed;
  return (
    !isValidSettlement(bet, result, payout) ||
    !isValidPromotionAmount(
      bet,
      result,
      payout,
      observed.promotionAmount ?? defaultPromotionAmount(bet, result, payout),
    )
  );
}

function reservedAlignment(
  bet: SportsbookBetRow,
  observed: SportsbookProviderBetStatus,
): Alignment {
  if (observed.status === 'rejected' || observed.status === 'not_found') {
    const reason = observed.status === 'rejected' ? 'rejected' : 'discarded';
    return { steps: [cancelStep(bet, reason)], mismatch: false };
  }
  return { steps: [confirmStep(bet), ...settleSteps(bet, observed, bet.version)], mismatch: false };
}

function settledAlignment(bet: SportsbookBetRow, observed: SportsbookProviderBetStatus): Alignment {
  if (observed.status === 'accepted') {
    return { steps: [reopenStep(bet)], mismatch: false };
  }
  if (observed.status !== 'settled') {
    return MISMATCH;
  }
  if (observed.result === bet.result && moneyEquals(observed.payout, bet.payoutTotal)) {
    return observed.promotionAmount === undefined ||
      moneyEquals(observed.promotionAmount, bet.promotionPaid)
      ? NONE
      : MISMATCH;
  }
  return {
    steps: [reopenStep(bet), ...settleSteps(bet, observed, bet.version + 1)],
    mismatch: false,
  };
}

export function alignmentSteps(
  bet: SportsbookBetRow,
  observed: SportsbookProviderBetStatus,
): Alignment {
  if (observed.status === 'pending') {
    return NONE;
  }
  if (observed.status === 'settled' && isImpossibleSettlement(bet, observed)) {
    return MISMATCH;
  }

  switch (bet.status) {
    case 'reserved':
      return reservedAlignment(bet, observed);
    case 'accepted':
      if (observed.status === 'accepted') {
        return NONE;
      }
      return observed.status === 'settled'
        ? { steps: settleSteps(bet, observed, bet.version), mismatch: false }
        : MISMATCH;
    case 'settled':
      return settledAlignment(bet, observed);
    case 'cancelled':
      return observed.status === 'rejected' || observed.status === 'not_found' ? NONE : MISMATCH;
  }
}
