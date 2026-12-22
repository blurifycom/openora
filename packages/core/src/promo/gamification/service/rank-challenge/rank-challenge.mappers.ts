import { asc } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { RankChallengeClaim } from '../../contract/index.js';
import { promoRankChallengeTier } from '../../schema/index.js';
import { TIER_COLUMNS } from './tier-columns.js';
import { withWinners } from './with-winners.js';
import { ladderVersion } from './ladder-version.js';
import type { UnnamedLadder } from './rank-challenge.types.js';

export async function toLadder(tx: DrizzleTx, fallbackCurrency: string): Promise<UnnamedLadder> {
  const rows = await tx
    .select({ ...TIER_COLUMNS, currency: promoRankChallengeTier.currency })
    .from(promoRankChallengeTier)
    .orderBy(asc(promoRankChallengeTier.position), asc(promoRankChallengeTier.id));
  return {
    currency: rows[0]?.currency ?? fallbackCurrency,
    version: ladderVersion(rows),
    tiers: await withWinners(
      tx,
      rows.map(({ currency: _currency, ...tier }) => tier),
    ),
  };
}

export const toClaim = (row: {
  tierId: Uuid;
  tierKey: string;
  userId: Uuid;
  username: string;
  cashAmount: string | null;
  physicalItem: string | null;
  claimedAt: Date;
  physicalFulfilledAt: Date | null;
  physicalFulfillmentNote: string | null;
}): RankChallengeClaim => ({
  tierId: row.tierId,
  tierKey: row.tierKey,
  userId: row.userId,
  username: row.username,
  cashAmount: row.cashAmount,
  physicalItem: row.physicalItem,
  claimedAt: row.claimedAt.toISOString(),
  physicalFulfilledAt: row.physicalFulfilledAt ? row.physicalFulfilledAt.toISOString() : null,
  physicalFulfillmentNote: row.physicalFulfillmentNote,
});
