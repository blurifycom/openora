import { and, eq, sql } from 'drizzle-orm';
import { type PromoGrant, promoGrant } from '../../schema/index.js';

export const LIVE_STATUSES = ['pending', 'active'] as const;

export const isLiveGrantOf = (userId: PromoGrant['userId']) =>
  and(
    eq(promoGrant.userId, userId),
    eq(promoGrant.status, 'active'),
    sql`${promoGrant.expiresAt} > now()`,
  );

export const isLiveGrantIn = (userId: PromoGrant['userId'], currency: PromoGrant['currency']) =>
  and(isLiveGrantOf(userId), eq(promoGrant.currency, currency));
