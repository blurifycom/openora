import { eq } from 'drizzle-orm';
import { walletAsset } from '../../schema/index.js';
import type { WalletDeps } from './deps.js';

export function assetsForCurrency(deps: WalletDeps, currency: string) {
  return deps.drizzle.db
    .select({
      network: walletAsset.network,
      minWithdrawal: walletAsset.minWithdrawal,
      withdrawalFee: walletAsset.withdrawalFee,
      withdrawalEnabled: walletAsset.withdrawalEnabled,
    })
    .from(walletAsset)
    .where(eq(walletAsset.currency, currency.toUpperCase()));
}
