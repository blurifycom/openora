import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { DRIZZLE, moneyEquals } from '@openora/core/server';
import { PromoOfferSchema } from '@openora/core/promo/contracts/bonus';
import { promoGrant } from '@openora/core/promo/schema/bonus';
import {
  bootWalletE2e,
  closeWalletE2e,
  deliverWebhook,
  newDepositScenario,
  type WalletE2e,
} from './support/wallet.js';

let e2e: WalletE2e;

beforeAll(async () => {
  e2e = await bootWalletE2e();
}, 120_000);

afterAll(() => closeWalletE2e(e2e));

it.each([
  { deposit: '100', granted: '200' },
  { deposit: '400', granted: '500' },
])(
  'grants $granted on a $deposit deposit when an offer is edited to 200 percent capped at 500',
  async ({ deposit, granted }) => {
    const player = await newDepositScenario(e2e, { minDeposit: '1' });
    const created = await e2e.admin.post('/backoffice/promo/offers', {
      key: `match-${randomUUID().slice(0, 8)}`,
      name: 'Double match',
      status: 'active',
      currency: player.currency,
      matchPercent: '150',
      maxGrantAmount: '500',
      minDeposit: '10',
      terms: { wageringMultiplier: '1', expiryDays: 7 },
      requiresOptIn: true,
    });
    expect(created.status).toBe(200);
    const offer = PromoOfferSchema.parse(await created.json());

    const edited = await e2e.admin.patch(`/backoffice/promo/offers/${offer.id}`, {
      matchPercent: '200',
    });
    expect(edited.status).toBe(200);

    expect((await player.client.post(`/promo/offers/${offer.id}/opt-in`)).status).toBe(200);
    expect((await deliverWebhook(e2e, player.deposit({ amount: deposit }))).status).toBe(200);

    const grants = await e2e.app.container
      .get(DRIZZLE)
      .db.select({ amount: promoGrant.grantedAmount })
      .from(promoGrant)
      .where(and(eq(promoGrant.userId, player.userId), eq(promoGrant.offerId, offer.id)));
    expect(grants.map(({ amount }) => moneyEquals(amount, granted))).toEqual([true]);
  },
);
