import { eq } from 'drizzle-orm';
import { moneyCompare, type DrizzleDb, type DrizzleTx } from '@openora/core/server';
import { walletAsset } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { UnsupportedNetworkError } from '../shared/shared.errors.js';
import { DepositDisabledError, BelowMinimumDepositError } from './deposit.errors.js';
import type { DepositAsset } from './deposit.types.js';

export function assertDepositAllowed(
  assets: readonly DepositAsset[],
  currency: string,
  network?: string,
): void {
  if (assets.length === 0) {
    if (network !== undefined) {
      throw new UnsupportedNetworkError(currency, network.toUpperCase());
    }
    return;
  }
  if (network === undefined) {
    if (!assets.some((asset) => asset.depositEnabled)) {
      throw new DepositDisabledError(currency, null);
    }
    return;
  }
  const wanted = network.toUpperCase();
  const asset = assets.find((candidate) => candidate.network.toUpperCase() === wanted);
  if (!asset) {
    throw new UnsupportedNetworkError(currency, wanted);
  }
  if (!asset.depositEnabled) {
    throw new DepositDisabledError(currency, asset.network);
  }
}

export function depositFloor(assets: readonly DepositAsset[], network?: string) {
  const wanted = network?.toUpperCase();
  const applicable = wanted
    ? assets.filter((asset) => asset.network.toUpperCase() === wanted)
    : assets;
  return applicable.reduce<DepositAsset | undefined>(
    (lowest, asset) =>
      !lowest || moneyCompare(asset.minDeposit, lowest.minDeposit) < 0 ? asset : lowest,
    undefined,
  );
}

export function assertAboveMinimumDeposit(
  assets: readonly DepositAsset[],
  amount: string,
  currency: string,
  network?: string,
): void {
  const floor = depositFloor(
    assets.filter((asset) => asset.depositEnabled),
    network,
  );
  if (floor && moneyCompare(amount, floor.minDeposit) < 0) {
    throw new BelowMinimumDepositError(amount, floor.minDeposit, currency, floor.network);
  }
}

export function selectDepositAssets(currency: string, db: DrizzleDb | DrizzleTx) {
  return db
    .select({
      network: walletAsset.network,
      minDeposit: walletAsset.minDeposit,
      depositEnabled: walletAsset.depositEnabled,
    })
    .from(walletAsset)
    .where(eq(walletAsset.currency, currency.toUpperCase()));
}

function depositAssetsForCurrency(
  deps: Pick<WalletDeps, 'drizzle'>,
  currency: string,
  db: DrizzleDb = deps.drizzle.db,
) {
  return selectDepositAssets(currency, db).for('share');
}

export async function assertDepositable(
  deps: Pick<WalletDeps, 'drizzle'>,
  { currency, amount, network }: { currency: string; amount?: string; network?: string },
  db: DrizzleDb = deps.drizzle.db,
) {
  const assets = await depositAssetsForCurrency(deps, currency, db);
  assertDepositAllowed(assets, currency, network);
  if (amount !== undefined) {
    assertAboveMinimumDeposit(assets, amount, currency, network);
  }
}
