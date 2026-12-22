import { and, eq } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import type { UpdateWalletAssetInput, AdminWalletAsset } from '../../contract/index.js';
import { walletAsset } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { assertAdapterSupports } from './assert-adapter-supports.js';
import { WalletAssetNotFoundError } from './asset.errors.js';
import { toWalletAssetDto } from './to-wallet-asset-dto.js';

export async function updateWalletAsset(
  deps: WalletDeps,
  adminId: User['id'],
  { currency, network, ...changes }: UpdateWalletAssetInput,
  meta?: ClientMeta,
): Promise<AdminWalletAsset> {
  return deps.drizzle.db.transaction(async (txn) => {
    const [before] = await txn
      .select()
      .from(walletAsset)
      .where(and(eq(walletAsset.currency, currency), eq(walletAsset.network, network)))
      .for('update');
    if (!before) {
      throw new WalletAssetNotFoundError(`${currency}/${network}`);
    }
    if (changes.providerAssetId !== undefined) {
      assertAdapterSupports(deps, currency, network, before.providerName ?? undefined);
    }
    const rows = await txn
      .update(walletAsset)
      .set(changes)
      .where(and(eq(walletAsset.currency, currency), eq(walletAsset.network, network)))
      .returning();
    const asset = toWalletAssetDto(
      findOneOrThrow(rows, new WalletAssetNotFoundError(`${currency}/${network}`)),
    );
    await deps.audit.recordInTransaction(txn, {
      actorId: adminId,
      actorType: 'admin',
      action: 'wallet.wallet_asset.updated',
      resourceType: 'wallet_asset',
      resourceId: asset.id,
      before: toWalletAssetDto(before),
      after: asset,
      ...meta,
    });
    return asset;
  });
}
