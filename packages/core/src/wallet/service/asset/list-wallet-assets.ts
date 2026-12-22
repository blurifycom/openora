import { asc, or, eq } from 'drizzle-orm';
import type { AdminWalletAsset, PublicWalletAsset } from '../../contract/index.js';
import { walletAsset } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { toWalletAssetDto } from './to-wallet-asset-dto.js';

const PUBLIC_ASSET_COLUMNS = {
  currency: walletAsset.currency,
  network: walletAsset.network,
  minDeposit: walletAsset.minDeposit,
  minWithdrawal: walletAsset.minWithdrawal,
  withdrawalFee: walletAsset.withdrawalFee,
  depositEnabled: walletAsset.depositEnabled,
  withdrawalEnabled: walletAsset.withdrawalEnabled,
};

export async function listWalletAssets(deps: WalletDeps): Promise<AdminWalletAsset[]> {
  const rows = await deps.drizzle.db
    .select()
    .from(walletAsset)
    .orderBy(asc(walletAsset.currency), asc(walletAsset.network));
  return rows.map(toWalletAssetDto);
}

export function listEnabledWalletAssets(deps: WalletDeps): Promise<PublicWalletAsset[]> {
  return deps.drizzle.db
    .select(PUBLIC_ASSET_COLUMNS)
    .from(walletAsset)
    .where(or(eq(walletAsset.depositEnabled, true), eq(walletAsset.withdrawalEnabled, true)))
    .orderBy(asc(walletAsset.currency), asc(walletAsset.network));
}
