import { eq, desc, sql, gt } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import { moneyCompare } from '@openora/core/server';
import type { PlayerRankChallenge } from '../../contract/index.js';
import { promoRankChallengeClaim, promoRankChallengeWager } from '../../schema/index.js';
import { withUsernames } from '../shared/with-usernames.js';
import type { RankChallengeDeps } from './rank-challenge.types.js';
import { readChallengeTiers } from './read-challenge-tiers.js';

async function readOwnPosition(
  deps: RankChallengeDeps,
  { ownIndex, lifetimeWagered }: { ownIndex: number; lifetimeWagered: string },
): Promise<number | null> {
  if (ownIndex !== -1) {
    return ownIndex + 1;
  }
  if (moneyCompare(lifetimeWagered, '0') <= 0) {
    return null;
  }
  const [{ count }] = await deps.drizzle.db
    .select({ count: sql<number>`count(*)::int` })
    .from(promoRankChallengeWager)
    .where(gt(promoRankChallengeWager.lifetimeWagered, lifetimeWagered));
  return (count ?? 0) + 1;
}

export async function getPlayerRankChallenge(
  deps: RankChallengeDeps,
  userId: Uuid,
): Promise<PlayerRankChallenge> {
  const ladder = await readChallengeTiers(deps);
  const claims = await deps.drizzle.db
    .select({ tierId: promoRankChallengeClaim.tierId })
    .from(promoRankChallengeClaim);
  const claimedIds = new Set(claims.map((c) => c.tierId));
  const nextTier = ladder.tiers.find((t) => !claimedIds.has(t.id)) ?? null;

  const [row] = await deps.drizzle.db
    .select({ lifetimeWagered: promoRankChallengeWager.lifetimeWagered })
    .from(promoRankChallengeWager)
    .where(eq(promoRankChallengeWager.userId, userId));
  const lifetimeWagered = row?.lifetimeWagered ?? '0';

  const top = await withUsernames(
    deps.identity,
    await deps.drizzle.db
      .select({
        userId: promoRankChallengeWager.userId,
        lifetimeWagered: promoRankChallengeWager.lifetimeWagered,
      })
      .from(promoRankChallengeWager)
      .orderBy(desc(promoRankChallengeWager.lifetimeWagered))
      .limit(5),
  );

  const leaderboard = top.map((r, index) => ({
    userId: r.userId,
    username: r.username,
    lifetimeWagered: r.lifetimeWagered,
    position: index + 1,
  }));

  const ownPosition = await readOwnPosition(deps, {
    ownIndex: leaderboard.findIndex((e) => e.userId === userId),
    lifetimeWagered,
  });

  return {
    currency: ladder.currency,
    lifetimeWagered,
    nextTier,
    leaderboard,
    ownPosition,
  };
}
