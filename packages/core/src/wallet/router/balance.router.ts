import { createEventStreamGenerator, getUserId, mapErrors } from '@openora/core/server';
import { type RealtimeTransport, type User } from '@openora/core/contracts';
import { type WalletBalanceUpdate } from '../contract/index.js';
import { WalletNotFoundError } from '../service/shared/shared.errors.js';
import { getBalance, getBalances } from '../service/balance/get-balance.js';
import { setActiveCurrency } from '../service/balance/set-active-currency.js';
import { type WalletOs, type WalletGroupDeps } from './shared.js';

export function walletBalanceChannel(userId: User['id']): string {
  return `wallet:balance:${userId}`;
}

function createWalletBalanceStream(
  realtime: RealtimeTransport,
  userId: User['id'],
  signal: AbortSignal | undefined,
): AsyncGenerator<WalletBalanceUpdate> {
  return createEventStreamGenerator(
    (push) => realtime.subscribe<WalletBalanceUpdate>(walletBalanceChannel(userId), push),
    { signal },
  );
}

export function walletBalanceRouter(os: WalletOs, { wallet, realtime }: WalletGroupDeps) {
  return {
    getBalance: os.getBalance.handler(({ context }) => getBalance(wallet, getUserId(context))),

    getBalances: os.getBalances.handler(({ context }) => getBalances(wallet, getUserId(context))),

    streamBalance: os.streamBalance.handler(({ signal, context }) => {
      return createWalletBalanceStream(realtime, getUserId(context), signal);
    }),

    setActiveCurrency: os.setActiveCurrency.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: WalletNotFoundError }, () =>
        setActiveCurrency(wallet, getUserId(context), input.currency),
      ),
    ),
  };
}
