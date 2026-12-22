import { type AdminGuard } from '@openora/core/server';
import { mapErrors } from '@openora/core/server';
import {
  SportsbookDebtClearedError,
  SportsbookDebtIdempotencyKeyReusedError,
  SportsbookDebtNotFoundError,
  SportsbookDebtNothingCollectedError,
} from '../service/debt/debt.errors.js';
import { listSportsbookDebts } from '../service/debt/list-sportsbook-debts.js';
import { collectSportsbookDebt } from '../service/debt/collect-sportsbook-debt.js';
import { writeOffSportsbookDebt } from '../service/debt/write-off-sportsbook-debt.js';
import { type SportsbookOs, type SportsbookRouterDeps } from './shared.js';

export function debtRouter(
  os: SportsbookOs,
  { debts }: SportsbookRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    listDebts: os.listDebts.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'sportsbook', 'view');
      return listSportsbookDebts(debts, input);
    }),

    collectDebt: os.collectDebt.handler(async ({ input, context }) => {
      const actor = await adminGuard.assert(context, 'sportsbook', 'configure');
      await adminGuard.assert(context, 'transaction', 'refund');
      return mapErrors(
        {
          NOT_FOUND: SportsbookDebtNotFoundError,
          CONFLICT: [
            SportsbookDebtClearedError,
            SportsbookDebtNothingCollectedError,
            SportsbookDebtIdempotencyKeyReusedError,
          ],
        },
        () => collectSportsbookDebt(debts, input.id, input, actor),
      );
    }),

    writeOffDebt: os.writeOffDebt.handler(async ({ input, context }) => {
      const actor = await adminGuard.assert(context, 'sportsbook', 'configure');
      await adminGuard.assert(context, 'transaction', 'refund');
      return mapErrors(
        {
          NOT_FOUND: SportsbookDebtNotFoundError,
          CONFLICT: [SportsbookDebtClearedError, SportsbookDebtIdempotencyKeyReusedError],
        },
        () => writeOffSportsbookDebt(debts, input.id, input, actor),
      );
    }),
  };
}
