import type { User, ClientMeta } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import type { CreateWalletAssetInput, AdminWalletAsset } from '../../contract/index.js';
import { walletAsset } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { assertProviderNameValid, assertAdapterSupports } from './assert-adapter-supports.js';
import { WalletAssetAlreadyExistsError } from './asset.errors.js';
import { toWalletAssetDto } from './to-wallet-asset-dto.js';

export async function createWalletAsset(
  deps: WalletDeps,
  adminId: User['id'],
  input: CreateWalletAssetInput,
  meta?: ClientMeta,
): Promise<AdminWalletAsset> {
  assertProviderNameValid(deps, input.providerName);
  assertAdapterSupports(deps, input.currency, input.network, input.providerName);
  return deps.drizzle.db.transaction(async (txn) => {
    const rows = await txn.insert(walletAsset).values(input).onConflictDoNothing().returning();
    const asset = toWalletAssetDto(findOneOrThrow(rows, new WalletAssetAlreadyExistsError()));
    await deps.audit.recordInTransaction(txn, {
      actorId: adminId,
      actorType: 'admin',
      action: 'wallet.wallet_asset.created',
      resourceType: 'wallet_asset',
      resourceId: asset.id,
      before: null,
      after: asset,
      ...meta,
    });
    return asset;
  });
}
