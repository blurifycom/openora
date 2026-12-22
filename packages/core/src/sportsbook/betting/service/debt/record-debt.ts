import { and, eq, sql } from 'drizzle-orm';
import { type DrizzleTx, findOneOrThrow } from '@openora/core/server';
import { SPORTSBOOK_HOLD_SOURCE } from '../../contract/index.js';
import {
  type SportsbookPlayerDebtRow,
  type SportsbookDebtShortfallRow,
  sportsbookPlayerDebt,
  sportsbookDebtShortfall,
} from '../../schema/index.js';
import { type SportsbookFindingArgs, fileFinding } from '../shared/file-finding.js';
import type { DebtChange } from '../shared/shared.types.js';
import { SportsbookDebtNotFoundError } from './debt.errors.js';
import type { DebtDeps } from './debt.types.js';

const HOLD_REASON = 'Outstanding sportsbook debt';

export async function recordDebt(
  deps: DebtDeps,
  tx: DrizzleTx,
  {
    userId,
    currency,
    shortfall,
    betId,
    type,
    finding,
  }: Pick<SportsbookPlayerDebtRow, 'userId' | 'currency'> &
    Pick<SportsbookDebtShortfallRow, 'betId' | 'type'> & {
      shortfall: string;
      finding: SportsbookFindingArgs;
    },
): Promise<DebtChange> {
  const [before] = await tx
    .select()
    .from(sportsbookPlayerDebt)
    .where(
      and(eq(sportsbookPlayerDebt.userId, userId), eq(sportsbookPlayerDebt.currency, currency)),
    )
    .for('update');
  const rows = await tx
    .insert(sportsbookPlayerDebt)
    .values({ userId, currency, owed: shortfall, outstanding: shortfall, status: 'open' })
    .onConflictDoUpdate({
      target: [sportsbookPlayerDebt.userId, sportsbookPlayerDebt.currency],
      set: {
        owed: sql`${sportsbookPlayerDebt.owed} + excluded.owed`,
        outstanding: sql`${sportsbookPlayerDebt.outstanding} + excluded.outstanding`,
        status: 'open',
      },
    })
    .returning();
  const debt = findOneOrThrow(rows, new SportsbookDebtNotFoundError(userId));
  await tx
    .insert(sportsbookDebtShortfall)
    .values({ debtId: debt.id, betId, type, amount: shortfall });
  await deps.wallet.placeWithdrawalHold(tx, {
    userId,
    source: SPORTSBOOK_HOLD_SOURCE,
    reason: HOLD_REASON,
  });
  await fileFinding(tx, finding);
  return {
    before,
    debt,
    cause: 'recorded',
    amount: shortfall,
    holdActive: true,
    actor: null,
  };
}
