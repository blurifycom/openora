import { eq } from 'drizzle-orm';
import { type AdminCaller, findOneOrThrow } from '@openora/core/server';
import type { SportsbookFinding } from '../../contract/index.js';
import { sportsbookReconciliationFinding, sportsbookBet } from '../../schema/index.js';
import {
  SportsbookFindingNotFoundError,
  SportsbookFindingResolvedError,
} from './finding.errors.js';
import { toFinding } from './finding.mappers.js';
import type { FindingDeps } from './finding.types.js';

export async function resolveSportsbookFinding(
  deps: FindingDeps,
  id: SportsbookFinding['id'],
  note: string,
  actor: AdminCaller,
): Promise<SportsbookFinding> {
  return deps.drizzle.db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(sportsbookReconciliationFinding)
      .where(eq(sportsbookReconciliationFinding.id, id))
      .for('update');
    if (!current) {
      throw new SportsbookFindingNotFoundError(id);
    }
    if (current.status !== 'open') {
      throw new SportsbookFindingResolvedError();
    }
    const [bet] = current.betId
      ? await tx
          .select({ currency: sportsbookBet.currency })
          .from(sportsbookBet)
          .where(eq(sportsbookBet.id, current.betId))
      : [];
    const currency = bet?.currency ?? null;
    const rows = await tx
      .update(sportsbookReconciliationFinding)
      .set({
        status: 'resolved',
        resolvedBy: actor.userId,
        resolvedAt: new Date(),
        resolutionNote: note,
      })
      .where(eq(sportsbookReconciliationFinding.id, id))
      .returning();
    const after = toFinding(findOneOrThrow(rows, new SportsbookFindingNotFoundError(id)), currency);
    await deps.audit.recordInTransaction(tx, {
      actorId: actor.userId,
      actorType: 'admin',
      action: 'sportsbook.finding.resolved',
      resourceType: 'sportsbook_reconciliation_finding',
      resourceId: id,
      before: toFinding(current, currency),
      after,
      ip: actor.ip,
      userAgent: actor.userAgent,
    });
    return after;
  });
}
