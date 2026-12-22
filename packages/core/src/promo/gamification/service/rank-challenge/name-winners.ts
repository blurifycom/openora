import { type Uuid, type IdentityReader, leaderboardNamesOf } from '@openora/core/contracts';

export async function nameWinners<
  T extends { winnerUserId: Uuid | null; claimedAt: string | null },
>(
  identity: IdentityReader,
  tiers: readonly T[],
): Promise<(T & { winnerUsername: string | null })[]> {
  const names = await leaderboardNamesOf(
    identity,
    tiers.flatMap((tier) => (tier.winnerUserId ? [tier.winnerUserId] : [])),
  );
  return tiers.map((tier) => {
    const name = tier.winnerUserId ? names.get(tier.winnerUserId) : undefined;
    return name
      ? { ...tier, winnerUsername: name.username }
      : { ...tier, winnerUserId: null, claimedAt: null, winnerUsername: null };
  });
}
