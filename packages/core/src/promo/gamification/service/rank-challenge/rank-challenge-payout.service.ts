import { mapConcurrent } from '@openora/core/server';
import { isNull, asc, eq } from 'drizzle-orm';
import type {
  Uuid,
  PlayEligibilityPort,
  WalletCommands,
  ExchangeRateReader,
  AuditWritePort,
  IdentityReader,
} from '@openora/core/contracts';
import type { DrizzleService, EventBus, DrizzleTx } from '@openora/core/server';
import { promoRankChallengeClaim, promoRankChallengeTier } from '../../schema/index.js';
import { announceCashCredit } from '../shared/announce-cash-credit.js';
import { priceForPayout } from '../shared/price-for-payout.js';
import { STUCK_AFTER_FAILURES } from '../shared/stuck-after-failures.js';
import type { RankChallengeWon } from './rank-challenge.types.js';

type Logger = {
  warn: (context: object, message: string) => void;
  error: (context: object, message: string) => void;
};

async function lockPendingClaim(tx: DrizzleTx, claimId: Uuid) {
  const [claim] = await tx
    .select({
      id: promoRankChallengeClaim.id,
      tierId: promoRankChallengeClaim.tierId,
      userId: promoRankChallengeClaim.userId,
      currency: promoRankChallengeClaim.currency,
      cashAmount: promoRankChallengeClaim.cashAmount,
      physicalItem: promoRankChallengeClaim.physicalItem,
      settledAt: promoRankChallengeClaim.settledAt,
    })
    .from(promoRankChallengeClaim)
    .where(eq(promoRankChallengeClaim.id, claimId))
    .for('update', { skipLocked: true });
  return claim && claim.settledAt === null ? claim : null;
}

type PendingClaim = NonNullable<Awaited<ReturnType<typeof lockPendingClaim>>>;

type RankChallengePayoutServiceOptions = {
  drizzle: DrizzleService;
  eligibility: PlayEligibilityPort | undefined;
  wallet: WalletCommands | undefined;
  rates: ExchangeRateReader;
  payoutCurrency: string;
  audit: AuditWritePort;
  events: EventBus;
  logger: Logger;
  identity: IdentityReader;
};

type RankChallengePayoutServiceDeps = RankChallengePayoutServiceOptions & {
  failures: Map<string, number>;
};

async function settlePending(deps: RankChallengePayoutServiceDeps): Promise<RankChallengeWon[]> {
  const pending = await deps.drizzle.db
    .select({ id: promoRankChallengeClaim.id })
    .from(promoRankChallengeClaim)
    .where(isNull(promoRankChallengeClaim.settledAt))
    .orderBy(asc(promoRankChallengeClaim.claimedAt));

  const won = await mapConcurrent(pending, 1, async ({ id }) => {
    try {
      const result = await deps.drizzle.db.transaction((tx) => settleOne(deps, tx, id));
      deps.failures.delete(id);
      return result ? [result] : [];
    } catch (err) {
      const failures = (deps.failures.get(id) ?? 0) + 1;
      deps.failures.set(id, failures);
      deps.logger.error({ err, claimId: id, failures }, 'rank challenge settlement failed');
      if (failures >= STUCK_AFTER_FAILURES) {
        deps.logger.error({ claimId: id, failures }, 'rank challenge settlement stuck');
      }
      return [];
    }
  });
  return won.flat();
}

async function settleOne(
  deps: RankChallengePayoutServiceDeps,
  tx: DrizzleTx,
  claimId: Uuid,
): Promise<RankChallengeWon | null> {
  const claim = await lockPendingClaim(tx, claimId);
  if (!claim) {
    return null;
  }
  const [tier] = await tx
    .select({ key: promoRankChallengeTier.key, name: promoRankChallengeTier.name })
    .from(promoRankChallengeTier)
    .where(eq(promoRankChallengeTier.id, claim.tierId));

  const restricted = (await deps.eligibility?.isRestricted(claim.userId, tx)) ?? true;
  if (claim.cashAmount !== null && restricted) {
    deps.logger.warn(
      { userId: claim.userId, tierId: claim.tierId },
      'rank challenge cash withheld - player restricted',
    );
  }
  const paid =
    claim.cashAmount !== null && !restricted
      ? await payCash(deps, tx, claim, claim.cashAmount)
      : { cashAmount: claim.cashAmount, currency: claim.currency, transactionId: null };

  await markSettled(deps, tx, claimId, restricted ? 'restricted' : 'granted');

  if (restricted) {
    return null;
  }
  const won: RankChallengeWon = {
    userId: claim.userId,
    tierId: claim.tierId,
    tierKey: tier?.key ?? '',
    tierName: tier?.name ?? '',
    cashAmount: paid.cashAmount,
    physicalItem: claim.physicalItem,
    currency: paid.currency,
    transactionId: paid.transactionId,
  };
  await announceWin(deps, tx, won);
  return won;
}

async function payCash(
  deps: RankChallengePayoutServiceDeps,
  tx: DrizzleTx,
  claim: PendingClaim,
  cashAmount: string,
) {
  if (!deps.wallet) {
    throw new Error('WALLET_COMMANDS is not bound');
  }
  const priced = await priceForPayout(
    tx,
    deps.rates,
    cashAmount,
    claim.currency,
    deps.payoutCurrency,
  );
  const sourceRef = `rank-challenge-payout:${claim.tierId}:${claim.userId}`;
  const credited = await deps.wallet.credit(tx, {
    userId: claim.userId,
    amount: priced.amount,
    currency: priced.currency,
    type: 'cashback',
    allowNewCurrency: true,
    allowNewWallet: true,
    providerRef: { providerName: 'promo-rank-challenge', providerRefId: sourceRef },
  });
  if (!credited.ok) {
    throw new Error(`rank challenge cash credit failed: ${credited.reason}`);
  }
  return {
    cashAmount: priced.amount,
    currency: priced.currency,
    transactionId: credited.moved ? credited.transactionId : null,
  };
}

async function markSettled(
  deps: RankChallengePayoutServiceDeps,
  tx: DrizzleTx,
  claimId: Uuid,
  outcome: 'restricted' | 'granted',
) {
  await tx
    .update(promoRankChallengeClaim)
    .set({ settledAt: new Date(), outcome, cashGrantId: null })
    .where(eq(promoRankChallengeClaim.id, claimId));

  await deps.audit.recordInTransaction(tx, {
    actorType: 'system',
    action: 'promo.rankChallenge.settled',
    resourceType: 'promo_rank_challenge_claim',
    resourceId: claimId,
    before: { settledAt: null },
    after: { settledAt: new Date().toISOString(), outcome },
  });
}

async function announceWin(
  deps: RankChallengePayoutServiceDeps,
  tx: DrizzleTx,
  won: RankChallengeWon,
) {
  await deps.events.emitInTransaction(tx, 'promo.rank-challenge.won', won);
  if (won.cashAmount !== null) {
    await announceCashCredit(
      tx,
      { events: deps.events, identity: deps.identity },
      {
        userId: won.userId,
        amount: won.cashAmount,
        currency: won.currency,
        transactionId: won.transactionId,
      },
    );
  }
}

export function createRankChallengePayoutService(options: RankChallengePayoutServiceOptions) {
  const deps: RankChallengePayoutServiceDeps = { ...options, failures: new Map<Uuid, number>() };
  return {
    settlePending: () => settlePending(deps),
  };
}

export type RankChallengePayoutService = ReturnType<typeof createRankChallengePayoutService>;
