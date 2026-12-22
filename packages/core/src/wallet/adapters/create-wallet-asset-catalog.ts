import { DrizzleService } from '@openora/core/server';
import { type WalletAsset, type WalletAssetCatalog } from '@openora/core/contracts';
import { and, asc, eq } from 'drizzle-orm';
import { walletAsset } from '../schema/index.js';

const ASSET_COLUMNS = {
  currency: walletAsset.currency,
  network: walletAsset.network,
  providerAssetId: walletAsset.providerAssetId,
  minDeposit: walletAsset.minDeposit,
  minWithdrawal: walletAsset.minWithdrawal,
  withdrawalFee: walletAsset.withdrawalFee,
  depositEnabled: walletAsset.depositEnabled,
  withdrawalEnabled: walletAsset.withdrawalEnabled,
};

export function createWalletAssetCatalog(drizzle: DrizzleService): WalletAssetCatalog {
  return {
    list: () => listAssets(drizzle),
    get: (currency, network) => getAsset(drizzle, currency, network),
  };
}

function listAssets(drizzle: DrizzleService): Promise<WalletAsset[]> {
  return drizzle.db
    .select(ASSET_COLUMNS)
    .from(walletAsset)
    .orderBy(asc(walletAsset.currency), asc(walletAsset.network));
}

async function getAsset(
  drizzle: DrizzleService,
  currency: string,
  network: string,
): Promise<WalletAsset | null> {
  const [row] = await drizzle.db
    .select(ASSET_COLUMNS)
    .from(walletAsset)
    .where(and(eq(walletAsset.currency, currency), eq(walletAsset.network, network)));
  return row ?? null;
}
