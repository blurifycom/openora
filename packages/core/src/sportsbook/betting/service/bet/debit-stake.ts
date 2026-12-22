import { RgLimitExceededError, WalletReplayMismatchError } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { SportsbookBetRow } from '../../schema/index.js';
import { LedgerRefusal, LedgerRaceLost } from './bet.errors.js';
import type { LedgerDeps, ReserveArgs } from './bet.types.js';
import { walletRef } from './wallet-ref.js';

async function debitWallet(
  deps: LedgerDeps,
  tx: DrizzleTx,
  bet: SportsbookBetRow,
  args: ReserveArgs,
) {
  try {
    return await deps.wallet.debit(tx, {
      userId: bet.userId,
      amount: bet.cashStake,
      type: 'bet',
      currency: bet.currency,
      providerRef: walletRef(args),
      context: { provider: args.provider, product: 'sportsbook' },
    });
  } catch (err) {
    if (err instanceof RgLimitExceededError) {
      throw new LedgerRefusal('limit');
    }
    if (err instanceof WalletReplayMismatchError) {
      throw new LedgerRaceLost('a stake', args, { userId: bet.userId }, err.transactionId);
    }
    throw err;
  }
}

export async function debitStake(
  deps: LedgerDeps,
  tx: DrizzleTx,
  bet: SportsbookBetRow,
  args: ReserveArgs,
) {
  const debit = await debitWallet(deps, tx, bet, args);
  if (!debit.ok) {
    throw new LedgerRefusal('insufficient_funds');
  }
  if (!debit.moved) {
    throw new LedgerRaceLost('a stake', args, { userId: bet.userId }, debit.replayedTransactionId);
  }
  return debit;
}
