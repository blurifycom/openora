import * as z from 'zod';
import { randomUUID } from 'node:crypto';
import { createCell, type Cell, queue, UuidSchema } from '@openora/core/contracts';
import { errorMessage, moneySubtract, moneyEquals, walkPages } from '@openora/core/server';
import type { WalletJobRun } from '../../schema/index.js';
import type { ReconciliationFindingInput } from '../reconciliation-finding/finding-values.js';
import { recordReconciliationFinding } from '../reconciliation-finding/record-reconciliation-finding.js';
import { claimRun, finishRun } from '../reconciliation/claim-run.js';
import { type ReconciliationDeps, reconciliationLogger } from '../reconciliation/deps.js';
import { DEFAULT_BATCH_SIZE } from '../reconciliation/run-reconciliation-cycle.js';
import { type BackfillMismatch, backfillBaselinePage } from './backfill-baseline-page.js';
import { checkLedgerPage } from './check-ledger-page.js';
import { type LedgerCut, readOpenTransactionBound } from './default-cut.js';
import { closeBaselinedUnchecked, fileLedgerFindings } from './file-ledger-findings.js';
import {
  type LedgerPairCheck,
  LEDGER_FINDING_LABEL,
  backfillMismatchKey,
  ledgerUncheckedKey,
  ledgerUncheckedDetail,
  ledgerBreachKey,
} from './ledger-pair-key.js';

const DEFAULT_LEDGER_INVARIANT_STALE_RUN_AFTER_MINUTES = 240;

const LEDGER_INVARIANT_JOB_NAME = 'wallet-ledger-invariant';

export const LEDGER_INVARIANT_QUEUE = queue(LEDGER_INVARIANT_JOB_NAME);

export const LedgerInvariantJobSchema = z.object({
  runId: UuidSchema.optional(),
  backfillBaselines: z.boolean().optional(),
});

type LedgerInvariantCounts = {
  baselinesInserted: number;
  baselinesSkipped: number;
  baselineMismatches: number;
  baselinesAdvanced: number;
  pairsChecked: number;
  needsBaseline: number;
  balanceBreaches: number;
  newBreaches: number;
};

const LEDGER_PAGE_MAX = 1000;

async function ledgerCut(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'],
  afterId: string | null,
): Promise<LedgerCut> {
  const { cutBefore, oldest } = await readOpenTransactionBound(deps.drizzle.db);
  const firstPage = afterId === null;
  if (firstPage && oldest && oldest.ageSeconds > deps.ledgerBaselineGraceSeconds) {
    reconciliationLogger.warn(
      {
        runId,
        pid: oldest.pid,
        applicationName: oldest.applicationName,
        ageSeconds: Math.round(oldest.ageSeconds),
        graceSeconds: deps.ledgerBaselineGraceSeconds,
      },
      'ledger invariant: an open transaction older than the grace holds the baseline cut back',
    );
  }
  return { graceSeconds: deps.ledgerBaselineGraceSeconds, cutBefore };
}

async function claimInvariantRun(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'],
  backfillBaselines: boolean,
) {
  const jobRunId = await claimRun(
    deps,
    runId,
    LEDGER_INVARIANT_JOB_NAME,
    deps.platformConfig?.wallet?.reconciliation?.ledgerInvariantStaleRunAfterMinutes ??
      DEFAULT_LEDGER_INVARIANT_STALE_RUN_AFTER_MINUTES,
  );
  if (!jobRunId && backfillBaselines) {
    await deps.audit.record({
      actorType: 'system',
      action: 'wallet.ledger_invariant_run.skipped',
      resourceType: 'wallet_job_run',
      resourceId: runId,
      after: { runId, backfillBaselines, reason: 'another ledger invariant run is in flight' },
    });
  }
  return jobRunId;
}

async function completeInvariantRun(
  deps: ReconciliationDeps,
  {
    jobRunId,
    runId,
    backfillBaselines,
    counts,
  }: {
    jobRunId: NonNullable<Awaited<ReturnType<typeof claimRun>>>;
    runId: WalletJobRun['runId'];
    backfillBaselines: boolean;
    counts: LedgerInvariantCounts;
  },
): Promise<void> {
  await deps.drizzle.db.transaction(async (txn) => {
    if (!(await finishRun(deps, { jobRunId, status: 'completed', summary: counts }, txn))) {
      return;
    }
    await deps.audit.recordInTransaction(txn, {
      actorType: 'system',
      action: 'wallet.ledger_invariant_run.completed',
      resourceType: 'wallet_job_run',
      resourceId: runId,
      after: { runId, backfillBaselines, ...counts },
    });
  });
}

function reportInvariantCounts(
  runId: WalletJobRun['runId'],
  { newBreaches, needsBaseline }: LedgerInvariantCounts,
): void {
  if (newBreaches > 0) {
    reconciliationLogger.error(
      { runId, newBreaches },
      'ledger invariant: wallet balances off their ledger',
    );
  }
  if (needsBaseline > 0) {
    reconciliationLogger.warn(
      { runId, needsBaseline },
      'ledger invariant: wallets hold legacy rows and no baseline, run the baseline backfill',
    );
  }
}

export async function runLedgerInvariantCheck(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'] = randomUUID(),
  { backfillBaselines = false }: { backfillBaselines?: boolean } = {},
): Promise<{ runId: WalletJobRun['runId'] } | null> {
  const jobRunId = await claimInvariantRun(deps, runId, backfillBaselines);
  if (!jobRunId) {
    return null;
  }
  const batchSize = Math.min(
    deps.platformConfig?.wallet?.reconciliation?.batchSize ?? DEFAULT_BATCH_SIZE,
    LEDGER_PAGE_MAX,
  );
  const tally = createCell<LedgerInvariantCounts>({
    baselinesInserted: 0,
    baselinesSkipped: 0,
    baselineMismatches: 0,
    baselinesAdvanced: 0,
    pairsChecked: 0,
    needsBaseline: 0,
    balanceBreaches: 0,
    newBreaches: 0,
  });
  try {
    if (backfillBaselines) {
      await backfillLedgerBaselines(deps, { runId, batchSize, tally });
    }
    await checkWalletBalances(deps, { runId, batchSize, tally });
    await completeInvariantRun(deps, {
      jobRunId,
      runId,
      backfillBaselines,
      counts: tally.get(),
    });
  } catch (err) {
    await finishRun(deps, {
      jobRunId,
      status: 'failed',
      summary: { ...tally.get(), error: errorMessage(err) },
    });
    await deps.audit.record({
      actorType: 'system',
      action: 'wallet.ledger_invariant_run.failed',
      resourceType: 'wallet_job_run',
      resourceId: runId,
      after: { runId, backfillBaselines, ...tally.get() },
    });
    throw err;
  }
  reportInvariantCounts(runId, tally.get());
  return { runId };
}

type LedgerWalk = {
  runId: WalletJobRun['runId'];
  batchSize: number;
  tally: Cell<LedgerInvariantCounts>;
};

async function backfillLedgerBaselines(
  deps: ReconciliationDeps,
  { runId, batchSize, tally }: LedgerWalk,
): Promise<void> {
  const pages = walkPages({
    read: async (after: string | null) =>
      backfillBaselinePage(
        deps.drizzle.db,
        after,
        batchSize,
        runId,
        await ledgerCut(deps, runId, after),
      ),
    next: (page) => (page.scanned < batchSize ? null : page.lastId),
  });
  for await (const page of pages) {
    tally.update((counts) => ({
      ...counts,
      baselinesInserted: counts.baselinesInserted + page.inserted,
      baselinesSkipped: counts.baselinesSkipped + page.skipped,
    }));
    for (const pair of page.mismatches) {
      tally.update((counts) => ({
        ...counts,
        baselineMismatches: counts.baselineMismatches + 1,
      }));
      await recordBackfillMismatch(deps, runId, pair);
    }
  }
}

async function recordBackfillMismatch(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'],
  pair: BackfillMismatch,
): Promise<void> {
  const drift = moneySubtract(pair.amount, pair.estimate);
  await recordReconciliationFinding(
    deps.drizzle.db,
    {
      runId,
      providerName: LEDGER_FINDING_LABEL,
      kind: 'ledger_invariant_unchecked',
      currency: pair.currency,
      externalId: backfillMismatchKey(pair.walletId, pair.currency, drift),
      detail: `wallet ${pair.walletId} would be baselined at ${pair.amount} ${pair.currency} (its balance less the rows after the cut) but its ledger last stamped a balance that carries forward to ${pair.estimate}, so it was not baselined`,
    },
    deps.audit,
  );
}

function uncheckedFinding(
  runId: WalletJobRun['runId'],
  pair: LedgerPairCheck,
): ReconciliationFindingInput {
  return {
    runId,
    providerName: LEDGER_FINDING_LABEL,
    kind: 'ledger_invariant_unchecked',
    currency: pair.currency,
    externalId: ledgerUncheckedKey(pair.walletId, pair.currency, pair.baselineId),
    detail: ledgerUncheckedDetail(pair),
  };
}

function breachFindings(
  runId: WalletJobRun['runId'],
  pair: LedgerPairCheck,
): ReconciliationFindingInput[] {
  const drift = moneySubtract(pair.balance, pair.expected);
  if (moneyEquals(drift, '0')) {
    return [];
  }
  reconciliationLogger.error(
    { runId, ...pair, drift },
    'ledger invariant: wallet balance off its ledger',
  );
  const amount = drift.replace(/^-/, '');
  return [
    {
      runId,
      providerName: LEDGER_FINDING_LABEL,
      kind: 'ledger_invariant_breach',
      currency: pair.currency,
      amount,
      externalId: ledgerBreachKey(pair.walletId, pair.currency, pair.baselineId, drift),
      detail: `wallet ${pair.walletId} holds ${pair.balance} ${pair.currency} but its ledger adds up to ${pair.expected}: the balance is ${drift.startsWith('-') ? 'short' : 'over'} by ${amount}`,
    },
  ];
}

function judgePairs(
  runId: WalletJobRun['runId'],
  page: readonly LedgerPairCheck[],
  counts: LedgerInvariantCounts,
) {
  const judged = page.map((pair) => {
    const unchecked = pair.unpricedRows > 0;
    return {
      unchecked,
      findings: unchecked ? [uncheckedFinding(runId, pair)] : breachFindings(runId, pair),
    };
  });
  return {
    findings: judged.flatMap(({ findings }) => findings),
    counts: {
      ...counts,
      pairsChecked: counts.pairsChecked + page.length,
      baselinesAdvanced:
        counts.baselinesAdvanced + page.filter((pair) => pair.advancedTo !== null).length,
      needsBaseline: counts.needsBaseline + judged.filter(({ unchecked }) => unchecked).length,
      balanceBreaches:
        counts.balanceBreaches +
        judged.filter(({ unchecked, findings }) => !unchecked && findings.length > 0).length,
    },
  };
}

async function checkWalletBalances(
  deps: ReconciliationDeps,
  { runId, batchSize, tally }: LedgerWalk,
): Promise<void> {
  const pages = walkPages({
    read: async (after: string | null) =>
      checkLedgerPage(
        deps.drizzle.db,
        after,
        batchSize,
        runId,
        await ledgerCut(deps, runId, after),
      ),
    next: (page) => (page.length < batchSize ? null : page.at(-1)?.id),
  });
  for await (const page of pages) {
    await closeBaselinedUnchecked(
      deps,
      runId,
      page.filter(
        (pair) => pair.unpricedRows === 0 && (pair.baselineId !== null || pair.advancedTo !== null),
      ),
    );
    const { findings, counts } = judgePairs(runId, page, tally.get());
    tally.set(counts);
    const filed = await fileLedgerFindings(deps, runId, findings);
    tally.update((current) => ({ ...current, newBreaches: current.newBreaches + filed }));
  }
}
