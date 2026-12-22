import { type SportsbookLedgerOutcome, LedgerProjectionStaleError } from '@openora/core/contracts';
import { isUniqueConstraintViolation } from '@openora/core/server';
import { fileFinding } from '../shared/file-finding.js';
import { LedgerRaceLost, LedgerRefusal } from './bet.errors.js';
import type { LedgerDeps, LedgerResult } from './bet.types.js';

export async function runLedgerOp(
  deps: LedgerDeps,
  op: () => Promise<LedgerResult>,
): Promise<SportsbookLedgerOutcome> {
  let result: LedgerResult;
  try {
    result = await op().catch((err: unknown) => {
      if (isUniqueConstraintViolation(err) || err instanceof LedgerRaceLost) {
        return op().catch((retryErr: unknown) => {
          throw retryErr instanceof LedgerRaceLost ? retryErr.refusal : retryErr;
        });
      }
      throw err;
    });
  } catch (err) {
    if (err instanceof LedgerProjectionStaleError) {
      return { status: 'refused', reason: 'player_blocked' };
    }
    if (!(err instanceof LedgerRefusal)) {
      throw err;
    }
    if (err.finding) {
      await fileFinding(deps.drizzle.db, err.finding);
    }
    return { status: 'refused', reason: err.reason };
  }
  return result.outcome;
}
