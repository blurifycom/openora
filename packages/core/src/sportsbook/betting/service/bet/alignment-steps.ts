import type { SportsbookProviderBetStatus } from '@openora/core/contracts';
import { moneyEquals } from '@openora/core/server';
import type { SportsbookBetRow } from '../../schema/index.js';
import { alignTxId } from './align-tx-id.js';
import type { LedgerStep } from './bet.types.js';
import { defaultPromotionAmount } from './default-promotion-amount.js';
import { isValidPromotionAmount } from './is-valid-promotion-amount.js';
import { isValidSettlement } from './is-valid-settlement.js';

type Alignment = { steps: LedgerStep[]; mismatch: boolean };

export function alignmentSteps(
  bet: SportsbookBetRow,
  observed: SportsbookProviderBetStatus,
): Alignment {
  const key = { provider: bet.provider, providerBetId: bet.providerBetId };
  const confirm = (): LedgerStep => ({
    kind: 'confirm',
    args: { ...key, providerTxId: alignTxId(bet, bet.version, 'confirm') },
  });
  const settle = (version: number): LedgerStep[] =>
    observed.status === 'settled'
      ? [
          {
            kind: 'settle',
            args: {
              ...key,
              providerTxId: alignTxId(bet, version, 'settle'),
              result: observed.result,
              payout: observed.payout,
              promotionAmount: observed.promotionAmount,
              expectedVersion: version,
            },
          },
        ]
      : [];
  const reopen = (): LedgerStep => ({
    kind: 'reopen',
    args: {
      ...key,
      providerTxId: alignTxId(bet, bet.version, 'reopen'),
      expectedVersion: bet.version,
    },
  });
  const none: Alignment = { steps: [], mismatch: false };
  const mismatch: Alignment = { steps: [], mismatch: true };
  if (observed.status === 'pending') {
    return none;
  }
  if (
    observed.status === 'settled' &&
    (!isValidSettlement(bet, observed.result, observed.payout) ||
      !isValidPromotionAmount(
        bet,
        observed.result,
        observed.payout,
        observed.promotionAmount ?? defaultPromotionAmount(bet, observed.result, observed.payout),
      ))
  ) {
    return mismatch;
  }

  switch (bet.status) {
    case 'reserved':
      if (observed.status === 'rejected' || observed.status === 'not_found') {
        return {
          steps: [
            {
              kind: 'cancel',
              args: {
                ...key,
                providerTxId: alignTxId(bet, bet.version, 'cancel'),
                reason: observed.status === 'rejected' ? 'rejected' : 'discarded',
              },
            },
          ],
          mismatch: false,
        };
      }
      return { steps: [confirm(), ...settle(bet.version)], mismatch: false };
    case 'accepted':
      if (observed.status === 'accepted') {
        return none;
      }
      return observed.status === 'settled'
        ? { steps: settle(bet.version), mismatch: false }
        : mismatch;
    case 'settled':
      if (observed.status === 'accepted') {
        return { steps: [reopen()], mismatch: false };
      }
      if (observed.status !== 'settled') {
        return mismatch;
      }
      if (observed.result === bet.result && moneyEquals(observed.payout, bet.payoutTotal)) {
        return observed.promotionAmount === undefined ||
          moneyEquals(observed.promotionAmount, bet.promotionPaid)
          ? none
          : mismatch;
      }
      return { steps: [reopen(), ...settle(bet.version + 1)], mismatch: false };
    case 'cancelled':
      return observed.status === 'rejected' || observed.status === 'not_found' ? none : mismatch;
  }
}
