import { eq } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { type PromoOffer as PromoOfferRow, promoOffer } from '../../schema/index.js';
import { OfferNotFoundError } from './offer.errors.js';

export async function requireOffer(tx: DrizzleTx, id: Uuid): Promise<PromoOfferRow> {
  const [row] = await tx.select().from(promoOffer).where(eq(promoOffer.id, id)).for('update');
  if (!row) {
    throw new OfferNotFoundError(id);
  }
  return row;
}
