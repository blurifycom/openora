import { and, eq, asc, sql } from 'drizzle-orm';
import type { Uuid, WalletCommands } from '@openora/core/contracts';
import {
  type DrizzleTx,
  MONEY_ZERO,
  moneyAdd,
  moneyCompare,
  moneyEquals,
  mapConcurrent,
} from '@openora/core/server';
import type { RakebackClaimOutcome } from '../../contract/index.js';
import {
  promoRakebackClaim,
  promoRakebackAccrual,
  promoRakebackClaimPayout,
} from '../../schema/index.js';
import { priceRakeback } from './price-rakeback.js';
import type { RakebackClaimDeps, RakebackClaimed, RakebackPaid } from './rakeback.types.js';
import {
  RakebackNothingToClaimError,
  RakebackBelowMinimumError,
  RakebackClaimConflictError,
  RakebackClaimRestrictedError,
  RakebackAccountBlockedError,
} from './rakeback.errors.js';
import { announceCashCredits } from '../shared/announce-cash-credits.js';
import { cashClaimBlocker } from '../shared/cash-claim-blocker.js';

async function replayRakebackClaim(tx: DrizzleTx, userId: Uuid, idempotencyKey: string) {
  const [claim] = await tx
    .select({ id: promoRakebackClaim.id })
    .from(promoRakebackClaim)
    .where(
      and(
        eq(promoRakebackClaim.userId, userId),
        eq(promoRakebackClaim.idempotencyKey, idempotencyKey),
      ),
    );
  if (!claim) {
    throw new Error('rakeback claim vanished after its idempotency conflict');
  }
  const paid = await tx
    .select({
      currency: promoRakebackClaimPayout.currency,
      amount: promoRakebackClaimPayout.amount,
    })
    .from(promoRakebackClaimPayout)
    .where(eq(promoRakebackClaimPayout.claimId, claim.id))
    .orderBy(asc(promoRakebackClaimPayout.currency));
  return {
    userId,
    claimId: claim.id,
    paid: paid.map((row) => ({ ...row, transactionId: null })),
  };
}

async function assertMayClaimRakeback(deps: RakebackClaimDeps, tx: DrizzleTx, userId: Uuid) {
  if (!deps.eligibility) {
    throw new Error('rakeback claim needs LEDGER_PLAY_ELIGIBILITY bound');
  }
  const blocker = await cashClaimBlocker(tx, deps.eligibility, userId, { lock: true });
  if (blocker === 'restricted') {
    throw new RakebackClaimRestrictedError();
  }
  if (blocker === 'account_blocked') {
    throw new RakebackAccountBlockedError();
  }
}

async function announceRakebackCredits(
  deps: RakebackClaimDeps,
  tx: DrizzleTx,
  userId: Uuid,
  paid: readonly RakebackPaid[],
) {
  const events = deps.events;
  if (!events) {
    return;
  }
  await announceCashCredits(tx, { events, identity: deps.identity }, userId, paid);
}

const PROVIDER_NAME = 'rakeback-claim';

type AccruedByCurrency = Map<string, { ids: string[]; amount: string }>;

async function readAccruedByCurrency(tx: DrizzleTx, userId: Uuid): Promise<AccruedByCurrency> {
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
  return new Map(
    [...new Set(rows.map((row) => row.currency))].map((currency) => {
      const accrued = rows.filter((row) => row.currency === currency);
      return [
        currency,
        {
          ids: accrued.map((row) => row.id),
          amount: accrued.reduce((sum, row) => moneyAdd(sum, row.amount), MONEY_ZERO),
        },
      ];
    }),
  );
}

async function assertClaimMinimum(
  deps: RakebackClaimDeps,
  tx: DrizzleTx,
  byCurrency: AccruedByCurrency,
) {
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

async function payClaimedCurrency(
  wallet: WalletCommands,
  tx: DrizzleTx,
  { claimId, userId }: { claimId: Uuid; userId: Uuid },
  { currency, ids, amount }: { currency: string; ids: string[]; amount: string },
): Promise<RakebackPaid> {
  const credited = await wallet.credit(tx, {
    userId,
    amount,
    currency,
    type: 'cashback',
    allowNewWallet: true,
    allowNewCurrency: true,
    providerRef: {
      providerName: PROVIDER_NAME,
      providerRefId: `${claimId}:${currency}`,
      responseSnapshot: { claimId },
    },
  });
  if (!credited.ok || !credited.moved) {
    throw new Error(
      `rakeback claim credit failed: ${credited.ok ? 'already credited' : credited.reason}`,
    );
  }
  const flipped = await tx
    .update(promoRakebackAccrual)
    .set({ status: 'claimed', claimId, settledAt: new Date() })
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
    claimId,
    userId,
    currency,
    amount,
    transactionId: credited.transactionId,
  });
  return { currency, amount, transactionId: credited.transactionId };
}

export async function settleRakebackClaim(
  deps: RakebackClaimDeps,
  tx: DrizzleTx,
  userId: Uuid,
  { idempotencyKey, outcome }: { idempotencyKey: string; outcome: RakebackClaimOutcome },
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
  const byCurrency = await readAccruedByCurrency(tx, userId);
  if (outcome === 'claimed') {
    await assertClaimMinimum(deps, tx, byCurrency);
  }

  const paid = await mapConcurrent([...byCurrency], 1, ([currency, accrued]) =>
    payClaimedCurrency(wallet, tx, { claimId: claim.id, userId }, { currency, ...accrued }),
  );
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
