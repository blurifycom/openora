import {
  resolveWalletTurnoverConfig,
  type JobQueueAdapter,
  type PlatformConfig,
} from '@openora/core/contracts';
import {
  CUSTODY_SWEEP_QUEUE,
  CustodySweepJobPayloadSchema,
} from '../service/custody-sweep/custody-sweep-queue.js';
import { runCustodySweep } from '../service/custody-sweep/run-custody-sweep.js';
import {
  LEDGER_INVARIANT_QUEUE,
  LedgerInvariantJobSchema,
  runLedgerInvariantCheck,
} from '../service/ledger-invariant/run-ledger-invariant-check.js';
import { runReconciliationCycle } from '../service/reconciliation/run-reconciliation-cycle.js';
import { turnoverOn, type WalletTurnoverDeps } from '../service/turnover/deps.js';
import {
  TURNOVER_PRICING_QUEUE,
  TurnoverPricingJobSchema,
  priceAllPending,
} from '../service/turnover/price-pending-now.js';
import {
  WALLET_RECONCILIATION_QUEUE,
  WalletReconciliationJobSchema,
  type WalletPluginContext,
} from './shared.js';
import { walletLogger } from '../service/shared/deps.js';
import { type WalletServices } from './services.js';

const DEFAULT_SWEEP_CRON = '*/15 * * * *';
const DEFAULT_LEDGER_INVARIANT_CRON = '30 3 * * *';

export function wireJobs(ctx: WalletPluginContext, services: WalletServices) {
  ctx.jobs.worker({
    queue: CUSTODY_SWEEP_QUEUE,
    schema: CustodySweepJobPayloadSchema,
    handler: async ({ payload }) => {
      const sweepSvc = services.sweep.peek();
      if (!sweepSvc) {
        throw new Error('wallet custody sweep: service not constructed yet');
      }
      await runCustodySweep(sweepSvc, payload.runId);
    },
  });

  ctx.jobs.worker({
    queue: WALLET_RECONCILIATION_QUEUE,
    schema: WalletReconciliationJobSchema,
    handler: async ({ payload }) => {
      const reconciliationRef = services.reconciliation.get();
      if (!reconciliationRef) {
        throw new Error('wallet reconciliation: service not constructed yet');
      }
      await runReconciliationCycle(reconciliationRef, payload.runId);
    },
  });

  ctx.jobs.worker({
    queue: LEDGER_INVARIANT_QUEUE,
    schema: LedgerInvariantJobSchema,
    handler: async ({ payload }) => {
      const reconciliationRef = services.reconciliation.get();
      if (!reconciliationRef) {
        throw new Error('wallet ledger invariant: service not constructed yet');
      }
      await runLedgerInvariantCheck(reconciliationRef, payload.runId, {
        backfillBaselines: payload.backfillBaselines,
      });
    },
  });

  ctx.jobs.worker({
    queue: TURNOVER_PRICING_QUEUE,
    schema: TurnoverPricingJobSchema,
    handler: async () => {
      const turnoverSvc = services.turnover.peek();
      if (!turnoverSvc) {
        throw new Error('wallet turnover pricing: service not constructed yet');
      }
      await priceAllPending(turnoverSvc);
    },
  });
}

type Schedules = { jobQueue: JobQueueAdapter; platformConfig: PlatformConfig | undefined };

export function scheduleCronJobs({ jobQueue, platformConfig }: Schedules) {
  const sweepCron = platformConfig?.wallet?.sweep?.cron ?? DEFAULT_SWEEP_CRON;
  void jobQueue
    .schedule(CUSTODY_SWEEP_QUEUE, 'wallet-custody-sweep.cron', {}, { cron: sweepCron })
    .catch((err) => walletLogger.error({ err }, 'wallet-custody-sweep schedule failed'));

  if (platformConfig?.wallet?.reconciliation) {
    void jobQueue
      .schedule(
        WALLET_RECONCILIATION_QUEUE,
        'wallet-reconciliation.cron',
        {},
        { cron: platformConfig.wallet.reconciliation.cron },
      )
      .catch((err) => walletLogger.error({ err }, 'wallet-reconciliation schedule failed'));
  }
  const ledgerInvariantCron =
    platformConfig?.wallet?.reconciliation?.ledgerInvariantCron ?? DEFAULT_LEDGER_INVARIANT_CRON;
  void jobQueue
    .schedule(
      LEDGER_INVARIANT_QUEUE,
      'wallet-ledger-invariant.cron',
      {},
      { cron: ledgerInvariantCron },
    )
    .catch((err) => walletLogger.error({ err }, 'wallet-ledger-invariant schedule failed'));
}

export function scheduleTurnoverPricing(
  { jobQueue, platformConfig }: Schedules,
  turnover: WalletTurnoverDeps,
) {
  if (turnoverOn(turnover)) {
    void jobQueue
      .schedule(
        TURNOVER_PRICING_QUEUE,
        'wallet-turnover-pricing.cron',
        {},
        { cron: resolveWalletTurnoverConfig(platformConfig?.wallet).pricingCron },
      )
      .catch((err) => walletLogger.error({ err }, 'wallet-turnover-pricing schedule failed'));
  }
}
