import { type AdminGuard } from '@openora/core/server';
import { getUserId, mapErrors } from '@openora/core/server';
import { UnsupportedAmountCurrencyError } from '../service/shared/shared.errors.js';
import { getTransactions } from '../service/history/get-transactions.js';
import { type WalletOs, type WalletGroupDeps } from './shared.js';

export function historyRouter(os: WalletOs, { wallet }: WalletGroupDeps, adminGuard: AdminGuard) {
  return {
    listTransactions: os.listTransactions.handler(({ context, input }) =>
      mapErrors({ BAD_REQUEST: UnsupportedAmountCurrencyError }, () =>
        getTransactions(wallet, { ...input, userId: getUserId(context), includeGrants: true }),
      ),
    ),

    listPlayerTransactions: os.listPlayerTransactions.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'transaction', 'view');
      return mapErrors({ BAD_REQUEST: UnsupportedAmountCurrencyError }, () =>
        getTransactions(wallet, { ...input, includeInternal: true }),
      );
    }),
  };
}
