import { and, eq, inArray } from 'drizzle-orm';
import type { User, PaymentAdapter, CustodyBalance, Uuid } from '@openora/core/contracts';
import { type WalletAssetRow, walletAsset, walletCustodySweep } from '../../schema/index.js';
import { recordReconciliationFinding } from '../reconciliation-finding/record-reconciliation-finding.js';
import {
  type CustodySweepDeps,
  IN_FLIGHT_STATUSES,
  type SweepConfig,
  type SweepCycleSummary,
  custodySweepLogger,
} from './deps.js';
import { gateSweepBalance } from './gate-sweep-balance.js';

async function assetFor(
  deps: CustodySweepDeps,
  currency: string,
  network: string,
): Promise<WalletAssetRow | null> {
  const [row] = await deps.drizzle.db
    .select()
    .from(walletAsset)
    .where(and(eq(walletAsset.currency, currency), eq(walletAsset.network, network)));
  return row ?? null;
}

async function hasInFlightSweep(
  deps: CustodySweepDeps,
  userId: User['id'],
  currency: string,
  network: string,
): Promise<boolean> {
  const [row] = await deps.drizzle.db
    .select({ id: walletCustodySweep.id })
    .from(walletCustodySweep)
    .where(
      and(
        eq(walletCustodySweep.userId, userId),
        eq(walletCustodySweep.currency, currency),
        eq(walletCustodySweep.network, network),
        inArray(walletCustodySweep.status, IN_FLIGHT_STATUSES),
      ),
    );
  return row !== undefined;
}

async function getPoolBalanceCached(
  cache: Map<string, string>,
  adapter: PaymentAdapter,
  currency: string,
  network: string,
): Promise<string | null> {
  if (!adapter.getPoolBalance) {
    return null;
  }
  const key = `${currency}:${network}`;
  const cached = cache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const balance = await adapter.getPoolBalance(currency, network);
  cache.set(key, balance);
  return balance;
}

export async function processBalance(
  deps: CustodySweepDeps,
  {
    providerName,
    adapter,
    balance,
    runId,
    sweepConfig,
    summary,
    poolBalanceCache,
  }: {
    providerName: string;
    adapter: PaymentAdapter;
    balance: CustodyBalance;
    runId: Uuid;
    sweepConfig: SweepConfig;
    summary: SweepCycleSummary;
    poolBalanceCache: Map<string, string>;
  },
): Promise<void> {
  const asset = await assetFor(deps, balance.currency, balance.network);
  if (!asset) {
    await recordReconciliationFinding(
      deps.drizzle.db,
      {
        runId,
        providerName,
        kind: 'unconfigured_asset',
        currency: balance.currency,
        network: balance.network,
        amount: balance.amount,
        externalId: `unconfigured:${providerName}:${balance.currency}:${balance.network}`,
        detail: `no wallet_asset configured for ${balance.currency}/${balance.network}`,
      },
      deps.audit,
    );
    return;
  }

  const gateArgs = {
    amount: balance.amount,
    estimatedFee: balance.estimatedFee,
    dustThreshold: asset.sweepDustThreshold ?? asset.minDeposit,
    feeMultiple: sweepConfig.feeMultiple,
    sweepFeeCeiling: asset.sweepFeeCeiling,
    poolLiquidityFloor: asset.poolLiquidityFloor,
  };
  let decision = gateSweepBalance({ ...gateArgs, poolBalance: null });
  if (decision === 'ceiling' && asset.poolLiquidityFloor) {
    const poolBalance = await getPoolBalanceCached(
      poolBalanceCache,
      adapter,
      balance.currency,
      balance.network,
    );
    decision = gateSweepBalance({ ...gateArgs, poolBalance });
  }

  if (decision === 'dust') {
    summary.skippedDust += 1;
    return;
  }
  if (decision === 'fee') {
    summary.skippedFee += 1;
    return;
  }
  if (decision === 'ceiling') {
    summary.skippedCeiling += 1;
    return;
  }

  if (await hasInFlightSweep(deps, balance.userId, balance.currency, balance.network)) {
    summary.inFlight += 1;
    return;
  }

  const [claimed] = await deps.drizzle.db
    .insert(walletCustodySweep)
    .values({
      userId: balance.userId,
      providerName,
      currency: balance.currency,
      network: balance.network,
      amount: balance.amount,
      estimatedFee: balance.estimatedFee,
      status: 'pending',
      runId,
    })
    .onConflictDoNothing()
    .returning();
  if (!claimed) {
    summary.inFlight += 1;
    return;
  }

  try {
    const treasuryRef = deps.platformConfig?.wallet?.treasuryRefs?.[providerName];
    const result = await adapter.sweepToPool?.(balance, {
      idempotencyKey: claimed.id,
      ...(treasuryRef ? { treasuryRef } : {}),
    });
    if (!result) {
      throw new Error(
        `provider "${providerName}" advertised listSweepableBalances but has no sweepToPool`,
      );
    }
    await deps.drizzle.db
      .update(walletCustodySweep)
      .set({
        status: 'processing',
        externalId: result.externalId,
        poolRef: result.poolRef ?? null,
      })
      .where(eq(walletCustodySweep.id, claimed.id));
    summary.swept += 1;
  } catch (err) {
    custodySweepLogger.warn(
      { err, sweepId: claimed.id },
      'sweepToPool threw; parking sweep as unknown',
    );
    await deps.drizzle.db
      .update(walletCustodySweep)
      .set({ status: 'unknown' })
      .where(eq(walletCustodySweep.id, claimed.id));
    summary.unknown += 1;
  }
}
