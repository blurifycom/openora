import { eq } from 'drizzle-orm';
import {
  type AdminCaller,
  type DrizzleTx,
  moneyCompare,
  uniqueConstraintName,
} from '@openora/core/server';
import type { SportsbookDebt } from '../../contract/index.js';
import {
  type SportsbookPlayerDebtRow,
  sportsbookPlayerDebt,
  sportsbookDebtAction,
} from '../../schema/index.js';
import { sportsbookLocks } from '../shared/sportsbook-locks.js';
import type { DebtChange, DebtMove } from '../shared/shared.types.js';
import { announceDebtChange } from './announce-debt-change.js';
import {
  SportsbookDebtNotFoundError,
  SportsbookDebtIdempotencyKeyReusedError,
  SportsbookDebtClearedError,
} from './debt.errors.js';
import { toDebt } from './debt.mappers.js';
import type { DebtDeps, DebtAction } from './debt.types.js';
import { writeDebtAudit } from './write-debt-audit.js';

export async function changeDebtAsAdmin(
  deps: DebtDeps,
  {
    id,
    request,
    actor,
    apply,
  }: {
    id: SportsbookDebt['id'];
    request: DebtAction;
    actor: AdminCaller;
    apply: (
      tx: DrizzleTx,
      debt: SportsbookPlayerDebtRow,
    ) => Promise<{ change: DebtChange; moves?: DebtMove[] }>;
  },
): Promise<SportsbookDebt> {
  const [found] = await deps.drizzle.db
    .select({ userId: sportsbookPlayerDebt.userId })
    .from(sportsbookPlayerDebt)
    .where(eq(sportsbookPlayerDebt.id, id));
  if (!found) {
    throw new SportsbookDebtNotFoundError(id);
  }
  try {
    return await deps.drizzle.db.transaction(async (tx) => {
      await sportsbookLocks.lockPlayer(tx, found.userId);
      const [stored] = await tx
        .select()
        .from(sportsbookDebtAction)
        .where(eq(sportsbookDebtAction.idempotencyKey, request.idempotencyKey));
      if (stored) {
        if (
          stored.debtId !== id ||
          stored.action !== request.action ||
          stored.reason !== request.reason
        ) {
          throw new SportsbookDebtIdempotencyKeyReusedError();
        }
        return stored.result;
      }
      const [debt] = await tx
        .select()
        .from(sportsbookPlayerDebt)
        .where(eq(sportsbookPlayerDebt.id, id))
        .for('update');
      if (!debt) {
        throw new SportsbookDebtNotFoundError(id);
      }
      if (moneyCompare(debt.outstanding, '0') <= 0) {
        throw new SportsbookDebtClearedError();
      }
      const { change, moves } = await apply(tx, debt);
      const result = toDebt(change.debt, change.holdActive);
      await tx.insert(sportsbookDebtAction).values({
        idempotencyKey: request.idempotencyKey,
        debtId: id,
        action: request.action,
        reason: request.reason,
        result,
        actorId: actor.userId,
      });
      await writeDebtAudit(deps, tx, change);
      await announceDebtChange(deps, tx, change, moves);
      return result;
    });
  } catch (err) {
    if (uniqueConstraintName(err) === 'sportsbook_debt_action_idempotency_key_unique') {
      throw new SportsbookDebtIdempotencyKeyReusedError();
    }
    throw err;
  }
}
