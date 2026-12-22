import type { SportsbookSettleArgs } from '@openora/core/contracts';
import { type DrizzleTx, isPositiveMoney, moneyCompare, moneySubtract } from '@openora/core/server';
import { SPORTSBOOK_WALLET_PROVIDER_PREFIX } from '../../contract/index.js';
import type { SportsbookPlayerDebtRow } from '../../schema/index.js';
import { collectIntoDebt } from './collect-into-debt.js';
import type { DebtDeps, DebtCollection, CollectionSlice } from './debt.types.js';
import { listOutstandingShortfalls } from './list-outstanding-shortfalls.js';

export async function offsetDebt(
  deps: DebtDeps,
  tx: DrizzleTx,
  debt: SportsbookPlayerDebtRow,
  {
    provider,
    payout,
    providerTxId,
  }: Pick<SportsbookSettleArgs, 'provider' | 'payout' | 'providerTxId'>,
): Promise<DebtCollection | null> {
  let left = payout;
  const slices: CollectionSlice[] = [];
  for (const shortfall of await listOutstandingShortfalls(tx, debt)) {
    if (!isPositiveMoney(left)) {
      break;
    }
    const amount = moneyCompare(left, shortfall.remaining) < 0 ? left : shortfall.remaining;
    left = moneySubtract(left, amount);
    slices.push({
      amount,
      type: shortfall.type,
      providerRef: {
        providerName: `${SPORTSBOOK_WALLET_PROVIDER_PREFIX}${shortfall.provider}`,
        providerRefId: `offset:${provider}:${providerTxId}:${shortfall.id}`,
        externalRoundId: shortfall.providerBetId,
      },
    });
  }
  return collectIntoDebt(deps, tx, debt, { slices, cause: 'offset', actor: null });
}
