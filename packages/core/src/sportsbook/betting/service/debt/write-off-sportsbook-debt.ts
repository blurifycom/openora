import { sql, eq } from 'drizzle-orm';
import { type AdminCaller, findOneOrThrow } from '@openora/core/server';
import type { SportsbookDebt, WriteOffSportsbookDebtInput } from '../../contract/index.js';
import { sportsbookPlayerDebt } from '../../schema/index.js';
import type { DebtChange } from '../shared/shared.types.js';
import { changeDebtAsAdmin } from './change-debt-as-admin.js';
import { SportsbookDebtNotFoundError } from './debt.errors.js';
import type { DebtDeps } from './debt.types.js';
import { releaseHoldIfClear } from './release-hold-if-clear.js';

export async function writeOffSportsbookDebt(
  deps: DebtDeps,
  id: SportsbookDebt['id'],
  { reason, idempotencyKey }: Pick<WriteOffSportsbookDebtInput, 'reason' | 'idempotencyKey'>,
  actor: AdminCaller,
): Promise<SportsbookDebt> {
  return changeDebtAsAdmin(deps, {
    id,
    request: { idempotencyKey, action: 'written_off', reason },
    actor,
    apply: async (tx, before) => {
      const rows = await tx
        .update(sportsbookPlayerDebt)
        .set({
          writtenOff: sql`${sportsbookPlayerDebt.writtenOff} + ${sportsbookPlayerDebt.outstanding}`,
          outstanding: '0',
          status: 'written_off',
          writtenOffBy: actor.userId,
          writtenOffReason: reason,
          writtenOffAt: new Date(),
        })
        .where(eq(sportsbookPlayerDebt.id, before.id))
        .returning();
      const debt = findOneOrThrow(rows, new SportsbookDebtNotFoundError(before.id));
      const change: DebtChange = {
        before,
        debt,
        cause: 'written_off',
        amount: before.outstanding,
        holdActive: await releaseHoldIfClear(deps, tx, debt.userId),
        actor,
        reason,
      };
      return { change };
    },
  });
}
