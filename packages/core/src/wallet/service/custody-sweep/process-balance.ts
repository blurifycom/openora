import { and, eq, inArray } from 'drizzle-orm';
import type { User, PaymentAdapter, CustodyBalance, Uuid } from '@openora/core/contracts';
import {
  type WalletAssetRow,
  type WalletCustodySweep,
  walletAsset,
  walletCustodySweep,
} from '../../schema/index.js';
import { recordReconciliationFinding } from '../reconciliation-finding/record-reconciliation-finding.js';
import { countSweep } from './count-sweep.js';
import {
  type CustodySweepDeps,
  IN_FLIGHT_STATUSES,
  type SweepConfig,
  type SweepSummaryCell,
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

const SKIPPED_COUNT = {
  dust: 'skippedDust',
  fee: 'skippedFee',
  ceiling: 'skippedCeiling',
} as const;

type BalanceInput = {
  providerName: string;
  adapter: PaymentAdapter;
  balance: CustodyBalance;
  runId: Uuid;
  sweepConfig: SweepConfig;
  summary: SweepSummaryCell;
  poolBalanceCache: Map<string, string>;
};

export async function processBalance(deps: CustodySweepDeps, input: BalanceInput): Promise<void> {
  const { providerName, adapter, balance, runId, summary } = input;
  const asset = await assetFor(deps, balance.currency, balance.network);
  if (!asset) {
    await reportUnconfiguredAsset(deps, { runId, providerName, balance });
    return;
  }

  const decision = await sweepDecision(asset, input);
  if (decision !== 'sweep') {
    countSweep(summary, SKIPPED_COUNT[decision]);
    return;
  }

  if (await hasInFlightSweep(deps, balance.userId, balance.currency, balance.network)) {
    countSweep(summary, 'inFlight');
    return;
  }

  const claimed = await claimSweep(deps, { providerName, balance, runId });
  if (!claimed) {
    countSweep(summary, 'inFlight');
    return;
  }

  const outcome = await submitSweep(deps, { providerName, adapter, balance, sweepId: claimed.id });
  countSweep(summary, outcome);
}

async function reportUnconfiguredAsset(
  deps: CustodySweepDeps,
  { runId, providerName, balance }: Pick<BalanceInput, 'runId' | 'providerName' | 'balance'>,
): Promise<void> {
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
}

async function sweepDecision(
  asset: WalletAssetRow,
  { adapter, balance, sweepConfig, poolBalanceCache }: BalanceInput,
) {
  const gateArgs = {
    amount: balance.amount,
    estimatedFee: balance.estimatedFee,
    dustThreshold: asset.sweepDustThreshold ?? asset.minDeposit,
    feeMultiple: sweepConfig.feeMultiple,
    sweepFeeCeiling: asset.sweepFeeCeiling,
    poolLiquidityFloor: asset.poolLiquidityFloor,
  };
  const decision = gateSweepBalance({ ...gateArgs, poolBalance: null });
  if (decision !== 'ceiling' || !asset.poolLiquidityFloor) {
    return decision;
  }
  const poolBalance = await getPoolBalanceCached(
    poolBalanceCache,
    adapter,
    balance.currency,
    balance.network,
  );
  return gateSweepBalance({ ...gateArgs, poolBalance });
}

async function claimSweep(
  deps: CustodySweepDeps,
  { providerName, balance, runId }: Pick<BalanceInput, 'providerName' | 'balance' | 'runId'>,
) {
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
  return claimed;
}

async function submitSweep(
  deps: CustodySweepDeps,
  {
    providerName,
    adapter,
    balance,
    sweepId,
  }: Pick<BalanceInput, 'providerName' | 'adapter' | 'balance'> & {
    sweepId: WalletCustodySweep['id'];
  },
): Promise<'swept' | 'unknown'> {
  try {
    const treasuryRef = deps.platformConfig?.wallet?.treasuryRefs?.[providerName];
    const result = await adapter.sweepToPool?.(balance, {
      idempotencyKey: sweepId,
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
      .where(eq(walletCustodySweep.id, sweepId));
    return 'swept';
  } catch (err) {
    custodySweepLogger.warn({ err, sweepId }, 'sweepToPool threw; parking sweep as unknown');
    await deps.drizzle.db
      .update(walletCustodySweep)
      .set({ status: 'unknown' })
      .where(eq(walletCustodySweep.id, sweepId));
    return 'unknown';
  }
}
