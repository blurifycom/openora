import type {
  LedgerPlayEligibilityPort,
  PlayEligibilityProjectionPort,
  PlayEligibilitySnapshot,
} from '@openora/core/contracts';
import type { DrizzleService } from '@openora/core/server';
import type { ProjectionFreshness } from '../shared/assert-fresh.js';
import { isRestricted, checkPlay, eligibilityOf, eligibilitiesOf } from './check-play.js';
import { type PlayEligibilityDeps, createPlayEligibilityDeps } from './deps.js';
import {
  writeEligibilityFromRemote,
  type ProjectionComparison,
  writeEligibility,
  beatEligibility,
  reconcileEligibility,
  compareEligibility,
} from './reconcile-eligibility.js';

export function createLedgerPlayEligibility(
  drizzle: Pick<DrizzleService, 'db'>,
  freshness?: ProjectionFreshness,
): LedgerPlayEligibilityPort &
  PlayEligibilityProjectionPort & {
    writeFromRemote: typeof writeEligibilityFromRemote;
    compare: (snapshots: readonly PlayEligibilitySnapshot[]) => Promise<ProjectionComparison>;
  } {
  const deps: PlayEligibilityDeps = createPlayEligibilityDeps(drizzle, freshness);
  return {
    isRestricted: (...args) => isRestricted(deps, ...args),
    checkPlay: (...args) => checkPlay(deps, ...args),
    stateOf: (...args) => eligibilityOf(deps, ...args),
    statesOf: (...args) => eligibilitiesOf(deps, ...args),
    write: writeEligibility,
    writeFromRemote: writeEligibilityFromRemote,
    heartbeat: () => beatEligibility(deps),
    reconcile: (...args) => reconcileEligibility(deps, ...args),
    compare: (...args) => compareEligibility(deps, ...args),
  };
}
