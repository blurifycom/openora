import { eq } from 'drizzle-orm';
import { type User, type ClientMeta, WAGER_PRODUCTS } from '@openora/core/contracts';
import type { TurnoverConfigView, UpdateTurnoverConfigInput } from '../../contract/index.js';
import { walletTurnoverConfig } from '../../schema/index.js';
import { type WalletTurnoverDeps, turnoverDb } from './deps.js';
import type { ProductOverrides } from './turnover.types.js';

export const CONFIG_KEY = 'global';

async function overrides(deps: WalletTurnoverDeps, tx?: unknown): Promise<ProductOverrides> {
  const [row] = await turnoverDb(deps, tx)
    .select({ productPercent: walletTurnoverConfig.productPercent })
    .from(walletTurnoverConfig)
    .where(eq(walletTurnoverConfig.singletonKey, CONFIG_KEY));
  return row?.productPercent ?? {};
}

function configView(deps: WalletTurnoverDeps, overrides: ProductOverrides): TurnoverConfigView {
  const { multiplier, creditTypes, countAtSettle, dustThreshold, productPercent } =
    deps.deps.config;
  return {
    multiplier,
    creditTypes,
    countAtSettle,
    dustThreshold,
    pivotCurrency: deps.deps.pivotCurrency,
    productPercent: { ...productPercent, ...overrides },
    overrides,
  };
}

export async function getTurnoverConfig(deps: WalletTurnoverDeps): Promise<TurnoverConfigView> {
  return configView(deps, await overrides(deps));
}

export async function updateTurnoverConfig(
  deps: WalletTurnoverDeps,
  adminId: User['id'],
  { productPercent }: UpdateTurnoverConfigInput,
  meta?: ClientMeta,
): Promise<TurnoverConfigView> {
  return deps.deps.drizzle.db.transaction(async (tx) => {
    await tx
      .insert(walletTurnoverConfig)
      .values({ singletonKey: CONFIG_KEY })
      .onConflictDoNothing({ target: walletTurnoverConfig.singletonKey });
    const [current] = await tx
      .select({ productPercent: walletTurnoverConfig.productPercent })
      .from(walletTurnoverConfig)
      .where(eq(walletTurnoverConfig.singletonKey, CONFIG_KEY))
      .for('update');
    const before = current?.productPercent ?? {};
    const next: ProductOverrides = Object.fromEntries(
      WAGER_PRODUCTS.flatMap((product) => {
        const change = productPercent[product];
        const value = change === undefined ? before[product] : change;
        return value === undefined || value === null ? [] : [[product, value]];
      }),
    );
    await tx
      .update(walletTurnoverConfig)
      .set({ productPercent: next, updatedBy: adminId })
      .where(eq(walletTurnoverConfig.singletonKey, CONFIG_KEY));
    await deps.deps.audit.recordInTransaction(tx, {
      actorId: adminId,
      actorType: 'admin',
      action: 'wallet.turnover_config.updated',
      resourceType: 'wallet_turnover_config',
      resourceId: null,
      before: { productPercent: before },
      after: { productPercent: next },
      ...meta,
    });
    return configView(deps, next);
  });
}
