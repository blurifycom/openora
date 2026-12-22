import type { DrizzleTx } from '@openora/core/server';
import type { DebtChange } from '../shared/shared.types.js';
import { debtSnapshot } from './debt.mappers.js';
import type { DebtDeps } from './debt.types.js';

export async function writeDebtAudit(
  deps: DebtDeps,
  tx: DrizzleTx,
  { before, debt, cause, amount, actor, reason, voided }: DebtChange,
): Promise<void> {
  await deps.audit.recordInTransaction(tx, {
    actorId: actor?.userId ?? null,
    actorType: actor ? 'admin' : 'system',
    action: 'sportsbook.debt.changed',
    resourceType: 'sportsbook_player_debt',
    resourceId: debt.id,
    before: debtSnapshot(before),
    after: { ...debtSnapshot(debt), cause, amount, ...(reason ? { reason } : {}), ...voided },
    ip: actor?.ip,
    userAgent: actor?.userAgent,
  });
}
