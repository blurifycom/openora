import { createCell } from '@openora/core/contracts';
import { reconciliationLogger } from './deps.js';

type CountKey =
  | 'missingDeposit'
  | 'currencyMismatch'
  | 'amountMismatch'
  | 'withdrawalsReconciled'
  | 'unknownAtProvider'
  | 'stuckSweeps'
  | 'stuckSwaps'
  | 'stuckWithdrawals'
  | 'swapFindingsClosed'
  | 'withdrawalFindingsClosed'
  | 'ledgerRequestMismatches'
  | 'unrequestedLedgerMoves'
  | 'projectionDrifts'
  | 'projectionFindingsClosed'
  | 'deliveryIncidents'
  | 'projectionRepairsDeferred'
  | 'unreconciledHours';

export type CycleCounts = Record<CountKey, number> & { failedChecks: string[] };

export type CycleTally = ReturnType<typeof createCycleTally>;

export function createCycleTally() {
  const counts = createCell<CycleCounts>({
    missingDeposit: 0,
    currencyMismatch: 0,
    amountMismatch: 0,
    withdrawalsReconciled: 0,
    unknownAtProvider: 0,
    stuckSweeps: 0,
    stuckSwaps: 0,
    stuckWithdrawals: 0,
    swapFindingsClosed: 0,
    withdrawalFindingsClosed: 0,
    ledgerRequestMismatches: 0,
    unrequestedLedgerMoves: 0,
    projectionDrifts: 0,
    projectionFindingsClosed: 0,
    deliveryIncidents: 0,
    failedChecks: [],
    projectionRepairsDeferred: 0,
    unreconciledHours: 0,
  });

  const add = (delta: Partial<Record<CountKey, number>>): void => {
    counts.update((current) => ({
      ...current,
      ...Object.fromEntries(
        (Object.entries(delta) as [CountKey, number][]).map(([key, n]) => [key, current[key] + n]),
      ),
    }));
  };

  const noteFailure = (check: string, context: Record<string, unknown>): void => {
    counts.update((current) =>
      current.failedChecks.includes(check)
        ? current
        : { ...current, failedChecks: [...current.failedChecks, check] },
    );
    reconciliationLogger.error(
      { ...context, check },
      'reconciliation: a check failed, the run goes on',
    );
  };

  return { read: counts.get, add, noteFailure };
}
