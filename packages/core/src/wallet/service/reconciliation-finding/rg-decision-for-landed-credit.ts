import type { RgLimitsPort, User, RgLimitDecision } from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import { findingLogger } from './insert-finding.js';

export async function rgDecisionForLandedCredit(
  db: DrizzleDb,
  rgLimits: RgLimitsPort | undefined,
  move: { userId: User['id']; attempted: string; currency: string },
  context: { externalId?: string | null; txHash?: string | null },
): Promise<Extract<RgLimitDecision, { allowed: false }> | null> {
  if (!rgLimits) {
    return null;
  }
  let decision: RgLimitDecision;
  try {
    decision = await rgLimits.checkDeposit(db, move.userId, move.attempted, move.currency);
  } catch (err) {
    findingLogger.error(
      { err, ...move, ...context },
      'RG limit check failed for money already credited - leaving the credit unchecked',
    );
    return null;
  }
  return decision.allowed ? null : decision;
}
