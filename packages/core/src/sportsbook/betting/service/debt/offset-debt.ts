import type { SportsbookSettleArgs } from '@openora/core/contracts';
import { type DrizzleTx, isPositiveMoney } from '@openora/core/server';
import { SPORTSBOOK_WALLET_PROVIDER_PREFIX } from '../../contract/index.js';
import type { SportsbookPlayerDebtRow } from '../../schema/index.js';
import { collectIntoDebt } from './collect-into-debt.js';
import { coveredPrefix } from './covered-prefix.js';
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
  const shortfalls = await listOutstandingShortfalls(tx, debt);
  const { count, left } = coveredPrefix(
    shortfalls.map((shortfall) => shortfall.remaining),
    payout,
  );
  const slices: CollectionSlice[] = shortfalls
    .slice(0, isPositiveMoney(left) ? count + 1 : count)
    .map((shortfall, i) => ({
      amount: i < count ? shortfall.remaining : left,
      type: shortfall.type,
      providerRef: {
        providerName: `${SPORTSBOOK_WALLET_PROVIDER_PREFIX}${shortfall.provider}`,
        providerRefId: `offset:${provider}:${providerTxId}:${shortfall.id}`,
        externalRoundId: shortfall.providerBetId,
      },
    }));
  return collectIntoDebt(deps, tx, debt, { slices, cause: 'offset', actor: null });
}
