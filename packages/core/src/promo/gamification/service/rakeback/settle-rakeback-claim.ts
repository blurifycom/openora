import { and, eq, asc, sql } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import {
  type DrizzleTx,
  MONEY_ZERO,
  moneyAdd,
  moneyCompare,
  moneyEquals,
} from '@openora/core/server';
import type { RakebackClaimOutcome } from '../../contract/index.js';
import {
  promoRakebackClaim,
  promoRakebackAccrual,
  promoRakebackClaimPayout,
} from '../../schema/index.js';
import { priceRakeback } from './price-rakeback.js';
import type { RakebackClaimDeps } from '../shared/deps.js';
import { announceRakebackCredits } from './announce-rakeback-credits.js';
import { assertMayClaimRakeback } from './assert-may-claim-rakeback.js';
import {
  RakebackNothingToClaimError,
  RakebackBelowMinimumError,
  RakebackClaimConflictError,
} from './rakeback.errors.js';
import type { RakebackClaimed, RakebackPaid } from './rakeback.types.js';
import { replayRakebackClaim } from './replay-rakeback-claim.js';

const PROVIDER_NAME = 'rakeback-claim';

export async function settleRakebackClaim(
  deps: RakebackClaimDeps,
  tx: DrizzleTx,
  userId: Uuid,
  idempotencyKey: string,
  outcome: RakebackClaimOutcome,
): Promise<RakebackClaimed> {
  const wallet = deps.wallet;
  if (!wallet) {
    throw new Error('rakeback claim needs WALLET_COMMANDS bound');
  }
  const [claim] = await tx
    .insert(promoRakebackClaim)
    .values({ userId, idempotencyKey, outcome })
    .onConflictDoNothing()
    .returning({ id: promoRakebackClaim.id });
  if (!claim) {
    return replayRakebackClaim(tx, userId, idempotencyKey);
  }
  if (outcome === 'claimed') {
    await assertMayClaimRakeback(deps, tx, userId);
  }
  const rows = await tx
    .select({
      id: promoRakebackAccrual.id,
      currency: promoRakebackAccrual.currency,
      amount: promoRakebackAccrual.amount,
    })
    .from(promoRakebackAccrual)
    .where(and(eq(promoRakebackAccrual.userId, userId), eq(promoRakebackAccrual.status, 'accrued')))
    .orderBy(asc(promoRakebackAccrual.currency), asc(promoRakebackAccrual.id));
  if (rows.length === 0) {
    throw new RakebackNothingToClaimError();
  }
  const byCurrency = new Map<string, { ids: string[]; amount: string }>();
  for (const row of rows) {
    const entry = byCurrency.get(row.currency) ?? { ids: [], amount: MONEY_ZERO };
    entry.ids.push(row.id);
    entry.amount = moneyAdd(entry.amount, row.amount);
    byCurrency.set(row.currency, entry);
  }
  if (outcome === 'claimed') {
    const totals = await priceRakeback(
      tx,
      deps.rates,
      deps.referenceCurrency,
      [...byCurrency].map(([currency, { amount }]) => ({ currency, amount })),
    );
    if (moneyCompare(totals.referenceTotal, deps.claimMinimum) < 0) {
      throw new RakebackBelowMinimumError();
    }
  }

  const paid: RakebackPaid[] = [];
  for (const [currency, { ids, amount }] of byCurrency) {
    const credited = await wallet.credit(tx, {
      userId,
      amount,
      currency,
      type: 'cashback',
      allowNewWallet: true,
      allowNewCurrency: true,
      providerRef: {
        providerName: PROVIDER_NAME,
        providerRefId: `${claim.id}:${currency}`,
        responseSnapshot: { claimId: claim.id },
      },
    });
    if (!credited.ok || !credited.moved) {
      throw new Error(
        `rakeback claim credit failed: ${credited.ok ? 'already credited' : credited.reason}`,
      );
    }
    const flipped = await tx
      .update(promoRakebackAccrual)
      .set({ status: 'claimed', claimId: claim.id, settledAt: new Date() })
      .where(
        and(
          sql`${promoRakebackAccrual.id} = any(${sql.param(ids)}::uuid[])`,
          eq(promoRakebackAccrual.status, 'accrued'),
        ),
      )
      .returning({ amount: promoRakebackAccrual.amount });
    const flippedTotal = flipped.reduce((sum, row) => moneyAdd(sum, row.amount), MONEY_ZERO);
    if (flipped.length !== ids.length || !moneyEquals(flippedTotal, amount)) {
      throw new RakebackClaimConflictError();
    }
    await tx.insert(promoRakebackClaimPayout).values({
      claimId: claim.id,
      userId,
      currency,
      amount,
      transactionId: credited.transactionId,
    });
    paid.push({ currency, amount, transactionId: credited.transactionId });
  }
  await deps.audit.recordInTransaction(tx, {
    actorId:
      outcome === 'claimed'
        ? ((await deps.identity.getPlayerIdByUserId(userId, tx)) ?? userId)
        : null,
    actorType: outcome === 'claimed' ? 'player' : 'system',
    action: outcome === 'claimed' ? 'promo.rakeback.claimed' : 'promo.rakeback.auto_paid',
    resourceType: 'promo_rakeback_claim',
    resourceId: claim.id,
    after: { userId, paid: paid.map(({ currency, amount }) => ({ currency, amount })) },
  });
  await announceRakebackCredits(deps, tx, userId, paid);
  deps.logger.info({ userId, claimId: claim.id, outcome, paid }, 'rakeback claimed');
  return { userId, claimId: claim.id, paid };
}
