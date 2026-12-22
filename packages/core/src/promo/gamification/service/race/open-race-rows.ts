import { and, lte, gt, isNull, asc } from 'drizzle-orm';
import type { DrizzleTx } from '@openora/core/server';
import { promoRace } from '../../schema/index.js';

export const openRaceRows = (tx: DrizzleTx, at: Date) =>
  tx
    .select({
      id: promoRace.id,
      currency: promoRace.currency,
      eligibleProducts: promoRace.eligibleProducts,
    })
    .from(promoRace)
    .where(and(lte(promoRace.startAt, at), gt(promoRace.endAt, at), isNull(promoRace.closedAt)))
    .orderBy(asc(promoRace.id));
