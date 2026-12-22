import type {
  PlayEligibilityProjectionPort,
  LedgerPlayEligibilityPort,
} from '@openora/core/contracts';
import type { DrizzleService } from '@openora/core/server';
import { createLedgerPlayEligibility } from './create-ledger-play-eligibility.js';

export function ledgerPlayEligibilityProjection(
  db: DrizzleService['db'],
): PlayEligibilityProjectionPort & LedgerPlayEligibilityPort {
  return createLedgerPlayEligibility({ db });
}
