import { WalletReplayMismatchError } from '@openora/core/contracts';
import { LedgerRaceLost } from './bet.errors.js';

export async function raceLostOnReplayMismatch<T>(
  raceLost: (walletTransactionId: string) => LedgerRaceLost,
  move: Promise<T>,
): Promise<T> {
  try {
    return await move;
  } catch (err) {
    if (err instanceof WalletReplayMismatchError) {
      throw raceLost(err.transactionId);
    }
    throw err;
  }
}
