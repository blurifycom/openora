import type { AdminCaller } from '@openora/core/server';
import {
  type SportsbookDebt,
  type CollectSportsbookDebtInput,
  SPORTSBOOK_WALLET_PROVIDER_PREFIX,
} from '../../contract/index.js';
import { changeDebtAsAdmin } from './change-debt-as-admin.js';
import { collectIntoDebt } from './collect-into-debt.js';
import { SportsbookDebtNothingCollectedError } from './debt.errors.js';
import type { DebtDeps } from './debt.types.js';
import { listOutstandingShortfalls } from './list-outstanding-shortfalls.js';

export async function collectSportsbookDebt(
  deps: DebtDeps,
  id: SportsbookDebt['id'],
  { idempotencyKey }: Pick<CollectSportsbookDebtInput, 'idempotencyKey'>,
  actor: AdminCaller,
): Promise<SportsbookDebt> {
  return changeDebtAsAdmin(deps, {
    id,
    request: { idempotencyKey, action: 'collected', reason: null },
    actor,
    apply: async (tx, debt) => {
      const shortfalls = await listOutstandingShortfalls(tx, debt);
      const collection = await collectIntoDebt(deps, tx, debt, {
        slices: shortfalls.map((shortfall) => ({
          amount: shortfall.remaining,
          type: shortfall.type,
          providerRef: {
            providerName: `${SPORTSBOOK_WALLET_PROVIDER_PREFIX}${shortfall.provider}`,
            providerRefId: `collect:${idempotencyKey}:${shortfall.id}`,
            externalRoundId: shortfall.providerBetId,
          },
        })),
        cause: 'collected',
        actor,
      });
      if (!collection) {
        throw new SportsbookDebtNothingCollectedError();
      }
      return { change: collection.change, moves: collection.moves };
    },
  });
}
