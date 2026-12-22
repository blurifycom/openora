import { and, eq, desc, sql } from 'drizzle-orm';
import {
  type DrizzleTx,
  isPositiveMoney,
  moneyEquals,
  moneySubtract,
  findOneOrThrow,
} from '@openora/core/server';
import { SPORTSBOOK_WALLET_PROVIDER_PREFIX } from '../../contract/index.js';
import {
  type SportsbookBetRow,
  type SportsbookPlayerDebtRow,
  type SportsbookDebtShortfallRow,
  sportsbookPlayerDebt,
  sportsbookDebtShortfall,
} from '../../schema/index.js';
import type { DebtChange } from '../shared/shared.types.js';
import { SportsbookDebtNotFoundError } from './debt.errors.js';
import type { DebtDeps } from './debt.types.js';
import { listOutstandingShortfalls } from './list-outstanding-shortfalls.js';
import { releaseHoldIfClear } from './release-hold-if-clear.js';

async function takeBackShortfall(
  tx: DrizzleTx,
  before: SportsbookPlayerDebtRow,
  shortfall: Pick<SportsbookDebtShortfallRow, 'id' | 'amount'>,
  remaining: string,
) {
  if (moneyEquals(remaining, shortfall.amount)) {
    await tx.delete(sportsbookDebtShortfall).where(eq(sportsbookDebtShortfall.id, shortfall.id));
  } else {
    await tx
      .update(sportsbookDebtShortfall)
      .set({ amount: moneySubtract(shortfall.amount, remaining) })
      .where(eq(sportsbookDebtShortfall.id, shortfall.id));
  }
  const rows = await tx
    .update(sportsbookPlayerDebt)
    .set({
      owed: sql`${sportsbookPlayerDebt.owed} - ${remaining}`,
      outstanding: sql`${sportsbookPlayerDebt.outstanding} - ${remaining}`,
      status: sql`case when ${sportsbookPlayerDebt.outstanding} - ${remaining} = 0 then 'cleared' else 'open' end::sportsbook_debt_status`,
    })
    .where(eq(sportsbookPlayerDebt.id, before.id))
    .returning();
  return findOneOrThrow(rows, new SportsbookDebtNotFoundError(before.id));
}

export async function cancelDebtForVoid(
  deps: DebtDeps,
  tx: DrizzleTx,
  bet: Pick<SportsbookBetRow, 'id' | 'userId' | 'currency' | 'provider' | 'providerBetId'>,
): Promise<{ change: DebtChange | undefined; collected: string } | undefined> {
  const [before] = await tx
    .select()
    .from(sportsbookPlayerDebt)
    .where(
      and(
        eq(sportsbookPlayerDebt.userId, bet.userId),
        eq(sportsbookPlayerDebt.currency, bet.currency),
      ),
    )
    .for('update');
  const [shortfall] = await tx
    .select()
    .from(sportsbookDebtShortfall)
    .where(and(eq(sportsbookDebtShortfall.betId, bet.id), eq(sportsbookDebtShortfall.type, 'bet')))
    .orderBy(desc(sportsbookDebtShortfall.seq))
    .limit(1);
  if (!before || shortfall?.debtId !== before.id) {
    return undefined;
  }
  const collected = await deps.walletReader.sumProviderTransactions(
    {
      providerName: `${SPORTSBOOK_WALLET_PROVIDER_PREFIX}${bet.provider}`,
      externalRoundId: bet.providerBetId,
      type: shortfall.type,
      providerRefSuffix: shortfall.id,
    },
    tx,
  );
  const remaining = isPositiveMoney(before.outstanding)
    ? ((await listOutstandingShortfalls(tx, before)).find((s) => s.id === shortfall.id)
        ?.remaining ?? '0')
    : '0';
  if (!isPositiveMoney(remaining) && !isPositiveMoney(collected)) {
    return { change: undefined, collected };
  }
  const debt = isPositiveMoney(remaining)
    ? await takeBackShortfall(tx, before, shortfall, remaining)
    : before;
  return {
    change: {
      before,
      debt,
      cause: 'voided',
      amount: remaining,
      holdActive: await releaseHoldIfClear(deps, tx, debt.userId),
      actor: null,
      reason: `cancelled by a void of sportsbook bet ${bet.id}`,
      voided: { shortfallId: shortfall.id, refunded: collected },
    },
    collected,
  };
}
