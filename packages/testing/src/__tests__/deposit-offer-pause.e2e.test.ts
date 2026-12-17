import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DRIZZLE, moneyEquals } from '@openora/core/server';
import { exchangeRateQuote } from '@openora/core/fx/schema/exchange-rate';
import { PromoOfferSchema } from '@openora/core/promo/contracts/bonus';
import { promoGrant } from '@openora/core/promo/schema/bonus';
import {
  balanceOf,
  bootWalletE2e,
  closeWalletE2e,
  deliverWebhook,
  newDepositScenario,
  type DepositScenario,
  type WalletE2e,
} from './support/wallet.js';

let e2e: WalletE2e;

beforeAll(async () => {
  e2e = await bootWalletE2e();
}, 120_000);

afterAll(() => closeWalletE2e(e2e));

const db = () => e2e.app.container.get(DRIZZLE).db;

async function pricedPlayer(usdPerUnit: string) {
  const scenario = await newDepositScenario(e2e, { minDeposit: '1', rated: false });
  await db().insert(exchangeRateQuote).values({
    baseCurrency: scenario.currency,
    quoteCurrency: 'USD',
    rate: usdPerUnit,
    providerAsOf: new Date(),
  });
  return scenario;
}

async function deposit(scenario: DepositScenario, amount: string) {
  const res = await deliverWebhook(e2e, scenario.deposit({ amount }));
  expect(res.status).toBe(200);
}

const grantsOf = (userId: string, offerId: string) =>
  db()
    .select()
    .from(promoGrant)
    .where(and(eq(promoGrant.userId, userId), eq(promoGrant.offerId, offerId)));

describe('a paused deposit offer', () => {
  it('stops granting deposits once paused and credits the deposit without a grant', async () => {
    const created = await e2e.admin.post('/backoffice/promo/offers', {
      key: `pause-${randomUUID().slice(0, 8)}`,
      name: 'Pausable deposit match',
      status: 'active',
      currency: 'USD',
      allCurrencies: true,
      matchPercent: '100',
      maxGrantAmount: '50',
      minDeposit: '10',
      terms: { wageringMultiplier: '1', expiryDays: 7, maxBet: '5' },
      requiresOptIn: true,
    });
    expect(created.status).toBe(200);
    const offer = PromoOfferSchema.parse(await created.json());

    const control = await pricedPlayer('0.5');
    const optedIn = await pricedPlayer('0.5');
    expect((await control.client.post(`/promo/offers/${offer.id}/opt-in`)).status).toBe(200);
    expect((await optedIn.client.post(`/promo/offers/${offer.id}/opt-in`)).status).toBe(200);

    await deposit(control, '30');
    expect(await grantsOf(control.userId, offer.id)).toHaveLength(1);

    const paused = await e2e.admin.patch(`/backoffice/promo/offers/${offer.id}`, {
      status: 'paused',
    });
    expect(paused.status).toBe(200);

    await deposit(optedIn, '30');
    expect(await grantsOf(optedIn.userId, offer.id)).toHaveLength(0);
    expect(moneyEquals(await balanceOf(e2e, optedIn.userId, optedIn.currency), '30')).toBe(true);
  });
});
