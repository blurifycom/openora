import type {
  ExchangeRateReader,
  RgLimitsPort,
  RgLimitLedgerPort,
  RgLimitsSnapshot,
} from '@openora/core/contracts';
import type { DrizzleService } from '@openora/core/server';
import type { ProjectionComparison } from '../ledger-play-eligibility/reconcile-eligibility.js';
import type { ProjectionFreshness } from '../shared/assert-fresh.js';
import { checkDeposit } from './check-deposit.js';
import { referenceCurrency } from './check-rg-limits.js';
import { checkWager } from './check-wager.js';
import { type RgLimitsDeps, createRgLimitsDeps } from './deps.js';
import {
  writeRgLimitsFromRemote,
  beatRgLimits,
  writeRgLimits,
  reconcileRgLimits,
  driftedRgLimits,
  compareRgLimits,
} from './reconcile-rg-limits.js';
import { spendFor } from './with-spend.js';

export function createLedgerRgLimits(
  drizzle: Pick<DrizzleService, 'db'>,
  rates: ExchangeRateReader | undefined,
  freshness?: ProjectionFreshness,
): RgLimitsPort &
  RgLimitLedgerPort & {
    writeFromRemote: typeof writeRgLimitsFromRemote;
    compare: (snapshots: readonly RgLimitsSnapshot[]) => Promise<ProjectionComparison>;
  } {
  const deps: RgLimitsDeps = createRgLimitsDeps(drizzle, rates, freshness);
  return {
    heartbeat: () => beatRgLimits(deps),
    checkDeposit: (tx, userId, amount, currency) =>
      checkDeposit(deps, tx, { userId, amount, currency }),
    checkWager: (tx, userId, amount, currency) =>
      checkWager(deps, tx, { userId, amount, currency }),
    referenceCurrency,
    write: writeRgLimits,
    writeFromRemote: writeRgLimitsFromRemote,
    reconcile: (...args) => reconcileRgLimits(deps, ...args),
    drifted: (...args) => driftedRgLimits(deps, ...args),
    compare: (...args) => compareRgLimits(deps, ...args),
    spendFor: (...[db, userId, type, period, from, limitCurrency]) =>
      spendFor(deps, db, { userId, type, period, from, limitCurrency }),
  };
}
