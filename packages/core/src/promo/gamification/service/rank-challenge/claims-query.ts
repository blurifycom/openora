import { eq } from 'drizzle-orm';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import { promoRankChallengeClaim, promoRankChallengeTier } from '../../schema/index.js';

export const claimsQuery = (db: DrizzleDb | DrizzleTx) =>
  db
    .select({
      tierId: promoRankChallengeClaim.tierId,
      tierKey: promoRankChallengeTier.key,
      userId: promoRankChallengeClaim.userId,
      cashAmount: promoRankChallengeClaim.cashAmount,
      physicalItem: promoRankChallengeClaim.physicalItem,
      claimedAt: promoRankChallengeClaim.claimedAt,
      physicalFulfilledAt: promoRankChallengeClaim.physicalFulfilledAt,
      physicalFulfillmentNote: promoRankChallengeClaim.physicalFulfillmentNote,
    })
    .from(promoRankChallengeClaim)
    .innerJoin(
      promoRankChallengeTier,
      eq(promoRankChallengeTier.id, promoRankChallengeClaim.tierId),
    );
