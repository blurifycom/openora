import { asc, or, eq, and } from 'drizzle-orm';
import type { WalletAsset, PublicWalletAsset } from '../../contract/index.js';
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

export async function listWalletAssets(deps: WalletDeps): Promise<WalletAsset[]> {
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

export async function getWalletAsset(
  deps: WalletDeps,
  currency: string,
  network: string,
): Promise<WalletAsset | null> {
  const [row] = await deps.drizzle.db
    .select()
    .from(walletAsset)
    .where(and(eq(walletAsset.currency, currency), eq(walletAsset.network, network)));
  return row ? toWalletAssetDto(row) : null;
}
