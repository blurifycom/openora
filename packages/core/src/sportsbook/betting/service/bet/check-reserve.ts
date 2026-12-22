import { eq } from 'drizzle-orm';
import { type DrizzleTx, isPositiveMoney, moneyCompare, moneyDivide } from '@openora/core/server';
import type { User } from '@openora/core/contracts';
import type { SportsbookConfig } from '../../contract/index.js';
import { sportsbookSession } from '../../schema/index.js';
import { readConfig } from '../config/read-config.js';
import { isLiveSession } from '../shared/is-live-session.js';
import { isPlayerRestricted } from '../shared/is-player-restricted.js';
import { LedgerRefusal, invalidAmount } from './bet.errors.js';
import type { LedgerDeps, ReserveArgs } from './bet.types.js';
import {
  fitsDecimals,
  isValidPotentialPayout,
  isValidPromotionPotential,
} from './is-valid-settlement.js';
import { resolveStake } from './resolve-stake.js';

async function readOffer(deps: LedgerDeps, tx: DrizzleTx, args: ReserveArgs) {
  const config = await readConfig(deps.config, tx);
  const offered = config.currencies.find((c) => c.currency === args.currency);
  if (!config.enabled || config.suspended) {
    throw new LedgerRefusal('suspended');
  }
  if (!offered) {
    throw new LedgerRefusal('currency_not_offered');
  }
  const [live] = await tx
    .select()
    .from(sportsbookSession)
    .where(eq(sportsbookSession.id, args.sessionId));
  if (
    !isLiveSession(live, args.provider) ||
    live.currency !== args.currency ||
    config.blockedCountries.includes(live.countryCode)
  ) {
    throw new LedgerRefusal('session_invalid');
  }
  return { config, offered, live };
}

function checkReserveAmounts(args: ReserveArgs, decimals: number, userId: User['id']) {
  if (
    !isPositiveMoney(args.stake) ||
    !fitsDecimals(args.stake, decimals) ||
    !isValidPotentialPayout(
      args.potentialPayout,
      resolveStake(args.stake, args.promotion).cashStake,
      decimals,
    ) ||
    (args.promotion?.potentialAmount !== undefined &&
      !isValidPromotionPotential(args.promotion.potentialAmount, args.potentialPayout, decimals))
  ) {
    throw invalidAmount(
      args,
      {
        providerBetId: args.providerBetId,
        currency: args.currency,
        stake: args.stake,
        potentialPayout: args.potentialPayout,
        potentialAmount: args.promotion?.potentialAmount ?? null,
        decimals,
      },
      { userId },
    );
  }
}

function checkPromotion(
  { promotion, stake }: ReserveArgs,
  { promotions }: Pick<SportsbookConfig, 'promotions'>,
  promotionUsdRate: string | null,
) {
  const cap = promotions.maxPromotionStakeUsd;
  if (
    promotion &&
    (!promotions.enabled ||
      (promotion.stake === 'promotion' &&
        cap !== null &&
        (promotionUsdRate === null || moneyCompare(stake, moneyDivide(cap, promotionUsdRate)) > 0)))
  ) {
    throw new LedgerRefusal('promotion_not_allowed');
  }
}

export async function checkReserve(
  deps: LedgerDeps,
  tx: DrizzleTx,
  {
    args,
    userId,
    promotionUsdRate,
  }: { args: ReserveArgs; userId: User['id']; promotionUsdRate: string | null },
) {
  const offer = await readOffer(deps, tx, args);
  checkReserveAmounts(args, offer.offered.decimals, userId);
  checkPromotion(args, offer.config, promotionUsdRate);
  const refusal = await deps.playEligibility.checkPlay(userId, tx);
  if (refusal) {
    throw new LedgerRefusal(refusal);
  }
  if (await isPlayerRestricted(tx, userId)) {
    throw new LedgerRefusal('sportsbook_restricted');
  }
  return offer;
}
