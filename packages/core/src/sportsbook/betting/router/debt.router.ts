import { mapErrors, requireAdmin, type AdminGuard } from '@openora/core/server';
import { collectSportsbookDebt } from '../service/debt/collect-sportsbook-debt.js';
import { SportsbookDebtNotFoundError } from '../service/debt/debt.errors.js';
import { listSportsbookDebts } from '../service/debt/list-sportsbook-debts.js';
import { writeOffSportsbookDebt } from '../service/debt/write-off-sportsbook-debt.js';
import { type SportsbookOs, type SportsbookRouterDeps } from './shared.js';

export function debtRouter(
  os: SportsbookOs,
  { debts }: SportsbookRouterDeps,
  adminGuard: AdminGuard,
) {
  const canView = requireAdmin(adminGuard, 'sportsbook', 'view');
  const canConfigure = requireAdmin(adminGuard, 'sportsbook', 'configure');

  return {
    listDebts: os.listDebts.use(canView).handler(({ input }) => listSportsbookDebts(debts, input)),

    collectDebt: os.collectDebt.use(canConfigure).handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'transaction', 'refund');
      return mapErrors({ NOT_FOUND: SportsbookDebtNotFoundError }, () =>
        collectSportsbookDebt(debts, input.id, input, context.admin),
      );
    }),

    writeOffDebt: os.writeOffDebt.use(canConfigure).handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'transaction', 'refund');
      return mapErrors({ NOT_FOUND: SportsbookDebtNotFoundError }, () =>
        writeOffSportsbookDebt(debts, input.id, input, context.admin),
      );
    }),
  };
}
