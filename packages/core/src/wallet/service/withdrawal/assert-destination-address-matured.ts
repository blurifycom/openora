import { and, eq, isNull } from 'drizzle-orm';
import { type User, resolveWithdrawalAddressWaitMs } from '@openora/core/contracts';
import {
  walletWithdrawalAddress,
  type WalletTransaction,
  walletTransaction,
} from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { DestinationAddressCoolingDownError } from './withdrawal.errors.js';

type SavedAddressQuery = {
  userId: User['id'];
  currency: string;
  network: string | null;
  address: string;
  destinationTag: string | null | undefined;
};

async function findSavedWithdrawalAddress(
  deps: Pick<WalletDeps, 'drizzle'>,
  { userId, currency, network, address, destinationTag }: SavedAddressQuery,
) {
  const [row] = await deps.drizzle.db
    .select({ createdAt: walletWithdrawalAddress.createdAt })
    .from(walletWithdrawalAddress)
    .where(
      and(
        eq(walletWithdrawalAddress.userId, userId),
        eq(walletWithdrawalAddress.currency, currency),
        eq(walletWithdrawalAddress.address, address),
        destinationTag
          ? eq(walletWithdrawalAddress.destinationTag, destinationTag)
          : isNull(walletWithdrawalAddress.destinationTag),
        ...(network ? [eq(walletWithdrawalAddress.network, network)] : []),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function assertDestinationAddressMatured(
  deps: Pick<WalletDeps, 'drizzle' | 'platformConfig'>,
  { userId, currency, network, address, destinationTag }: SavedAddressQuery,
) {
  const saved = await findSavedWithdrawalAddress(deps, {
    userId,
    currency,
    network,
    address,
    destinationTag,
  });
  if (!saved) {
    throw new DestinationAddressCoolingDownError(null);
  }
  const usableFrom = new Date(saved.createdAt.getTime() + withdrawalAddressWaitMs(deps));
  if (usableFrom.getTime() > Date.now()) {
    throw new DestinationAddressCoolingDownError(usableFrom);
  }
}

export function withdrawalAddressWaitMs(deps: Pick<WalletDeps, 'platformConfig'>): number {
  return resolveWithdrawalAddressWaitMs(deps.platformConfig?.wallet);
}

export async function destinationIsUnmatured(
  deps: WalletDeps,
  transactionId: WalletTransaction['id'],
  userId: User['id'],
  currency: string,
): Promise<boolean> {
  const [tx] = await deps.drizzle.db
    .select({
      address: walletTransaction.destinationAddress,
      tag: walletTransaction.destinationTag,
      network: walletTransaction.network,
    })
    .from(walletTransaction)
    .where(eq(walletTransaction.id, transactionId));
  if (!tx?.address) {
    return false;
  }
  const saved = await findSavedWithdrawalAddress(deps, {
    userId,
    currency,
    network: tx.network,
    address: tx.address,
    destinationTag: tx.tag,
  });
  return !saved || saved.createdAt.getTime() + withdrawalAddressWaitMs(deps) > Date.now();
}
