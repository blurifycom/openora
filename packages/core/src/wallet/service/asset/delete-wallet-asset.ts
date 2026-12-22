import { and, eq, sql, count, inArray } from 'drizzle-orm';
import type { WalletTransactionStatus, User, ClientMeta } from '@openora/core/contracts';
import {
  walletAsset,
  walletBalance,
  walletDepositAddress,
  walletTransaction,
} from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import {
  WalletAssetInUseError,
  WalletAssetHasIssuedAddressesError,
  WalletAssetHasInFlightTransactionsError,
} from './asset.errors.js';
import { toWalletAssetDto } from './to-wallet-asset-dto.js';

export const IN_FLIGHT_TRANSACTION_STATUSES = [
  'pending',
  'on_hold',
  'processing',
] as const satisfies readonly WalletTransactionStatus[];

export async function deleteWalletAsset(
  deps: Pick<WalletDeps, 'drizzle' | 'audit'>,
  {
    adminId,
    currency,
    network,
    meta,
  }: {
    adminId: User['id'];
    currency: string;
    network: string;
    meta?: ClientMeta;
  },
): Promise<boolean> {
  return deps.drizzle.db.transaction(async (txn) => {
    const [before] = await txn
      .select()
      .from(walletAsset)
      .where(and(eq(walletAsset.currency, currency), eq(walletAsset.network, network)))
      .for('update');
    if (!before) {
      return false;
    }
    const held = await txn
      .select({ id: walletBalance.id })
      .from(walletBalance)
      .where(and(eq(walletBalance.currency, currency), sql`${walletBalance.amount} > 0`))
      .for('update');
    if (held.length > 0) {
      throw new WalletAssetInUseError();
    }
    const [issued] = await txn
      .select({ n: count() })
      .from(walletDepositAddress)
      .where(
        and(eq(walletDepositAddress.currency, currency), eq(walletDepositAddress.network, network)),
      );
    if ((issued?.n ?? 0) > 0) {
      throw new WalletAssetHasIssuedAddressesError();
    }
    const [inFlight] = await txn
      .select({ n: count() })
      .from(walletTransaction)
      .where(
        and(
          eq(walletTransaction.currency, currency),
          eq(walletTransaction.network, network),
          inArray(walletTransaction.status, [...IN_FLIGHT_TRANSACTION_STATUSES]),
        ),
      );
    if ((inFlight?.n ?? 0) > 0) {
      throw new WalletAssetHasInFlightTransactionsError();
    }
    await txn
      .delete(walletAsset)
      .where(and(eq(walletAsset.currency, currency), eq(walletAsset.network, network)));
    await deps.audit.recordInTransaction(txn, {
      actorId: adminId,
      actorType: 'admin',
      action: 'wallet.wallet_asset.deleted',
      resourceType: 'wallet_asset',
      resourceId: before.id,
      before: toWalletAssetDto(before),
      after: null,
      ...meta,
    });
    return true;
  });
}
