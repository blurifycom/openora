import { createCell, type Uuid } from '@openora/core/contracts';
import { mapConcurrent } from '@openora/core/server';
import { claimSweepRun, finishSweepRun } from './claim-sweep-run.js';
import { countSweep } from './count-sweep.js';
import { type CustodySweepDeps, type SweepCycleSummary, custodySweepLogger } from './deps.js';
import { processBalance } from './process-balance.js';
import { resolveInFlightSweeps } from './resolve-in-flight-sweeps.js';

export async function runCustodySweep(
  deps: CustodySweepDeps,
  requestedRunId?: Uuid,
): Promise<{ runId: Uuid; summary: SweepCycleSummary } | null> {
  const sweepConfig = deps.platformConfig?.wallet?.sweep;
  if (!sweepConfig) {
    return null;
  }

  const claim = await claimSweepRun(deps, requestedRunId, sweepConfig.staleRunAfterMinutes);
  if (!claim) {
    return null;
  }
  const { runId, jobRunId } = claim;

  const summary = createCell<SweepCycleSummary>({
    considered: 0,
    swept: 0,
    skippedDust: 0,
    skippedFee: 0,
    skippedCeiling: 0,
    inFlight: 0,
    failed: 0,
    unknown: 0,
  });

  try {
    await resolveInFlightSweeps(deps, sweepConfig.concurrency, sweepConfig.batchSize);

    const poolBalanceCache = new Map<string, string>();
    for (const providerName of deps.paymentProviders.names()) {
      const adapter = deps.paymentProviders.get(providerName)?.adapter;
      if (!adapter?.listSweepableBalances) {
        continue;
      }
      if (!adapter.sweepToPool) {
        custodySweepLogger.error(
          { providerName },
          'provider lists sweepable balances but cannot sweep them; skipping',
        );
        continue;
      }
      const balances = (await adapter.listSweepableBalances()).slice(0, sweepConfig.batchSize);
      countSweep(summary, 'considered', balances.length);
      await mapConcurrent(balances, sweepConfig.concurrency, (balance) =>
        processBalance(deps, {
          providerName,
          adapter,
          balance,
          runId,
          sweepConfig,
          summary,
          poolBalanceCache,
        }),
      );
    }
  } catch (err) {
    await finishSweepRun(deps, { jobRunId, runId, summary, status: 'failed', err });
    throw err;
  }

  await finishSweepRun(deps, { jobRunId, runId, summary });
  return { runId, summary: summary.get() };
}
