import { type Uuid, withTurnoverLock } from '@openora/core/contracts';
import type { AdminPlayerFunds } from '../../contract/index.js';
import type { PlayerFundsDeps } from '../shared/deps.js';

const SNAPSHOT_READ = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

export function readPlayerFunds(deps: PlayerFundsDeps, userId: Uuid): Promise<AdminPlayerFunds> {
  return deps.drizzle.db.transaction(async (tx) => {
    const { activeCurrency, balances } = await deps.wallet.getBalances(userId, tx);
    const locks = await deps.locks.readLockedFunds(tx, {
      userId,
      balances: balances.map(({ currency, balance }) => ({
        currency: currency.toUpperCase(),
        realBalance: balance,
      })),
    });
    const turnover = await deps.wallet.readTurnover?.(userId, tx);
    const merged = balances.map((row, i) => {
      const lock = locks[i];
      if (!lock) {
        throw new Error(`no lock reading for ${row.currency}`);
      }
      return turnover?.enabled ? withTurnoverLock(row, lock, turnover.locked) : { ...row, ...lock };
    });
    return turnover?.enabled
      ? { activeCurrency, balances: merged, turnover }
      : { activeCurrency, balances: merged };
  }, SNAPSHOT_READ);
}
