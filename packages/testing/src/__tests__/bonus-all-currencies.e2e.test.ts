import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import * as z from 'zod';
import { UuidSchema } from '@openora/core/contracts';
import { DRIZZLE, moneyEquals } from '@openora/core/server';
import { exchangeRateQuote } from '@openora/core/fx/schema/exchange-rate';
import {
  PlayerOfferSchema,
  PromoOfferSchema,
  PublicOfferSchema,
  type PromoOffer,
} from '@openora/core/promo/contracts/bonus';
import { promoGrant } from '@openora/core/promo/schema/bonus';
import { ledgerUserLimit } from '@openora/core/wallet/schema';
import {
  balanceOf,
  bootWalletE2e,
  closeWalletE2e,
  deliverWebhook,
  newDepositScenario,
  requestDepositAddress,
  waitForAudit,
  type DepositScenario,
  type WalletE2e,
} from './support/wallet.js';

const NETWORK = 'TESTCHAIN';

let e2e: WalletE2e;
const created: string[] = [];

beforeAll(async () => {
  e2e = await bootWalletE2e();
}, 120_000);

afterEach(async () => {
  for (const id of created.splice(0)) {
    await e2e.admin.patch(`/backoffice/promo/offers/${id}`, { status: 'archived' });
  }
});

afterAll(() => closeWalletE2e(e2e));

const db = () => e2e.app.container.get(DRIZZLE).db;

async function pricedPlayer(usdPerUnit?: string) {
  const scenario = await newDepositScenario(e2e, { minDeposit: '1', rated: false });
  if (usdPerUnit !== undefined) {
    await db().insert(exchangeRateQuote).values({
      baseCurrency: scenario.currency,
      quoteCurrency: 'USD',
      rate: usdPerUnit,
      providerAsOf: new Date(),
    });
  }
  return scenario;
}

async function limitDepositsIn(scenario: DepositScenario) {
  await db().insert(ledgerUserLimit).values({
    limitId: randomUUID(),
    userId: scenario.userId,
    type: 'deposit',
    period: 'monthly',
    amount: '1000000',
    currency: scenario.currency,
    changedAt: new Date(),
  });
}

const offerBody = (overrides: Record<string, unknown> = {}) => ({
  key: `all-${randomUUID().slice(0, 8)}`,
  name: 'All currencies welcome',
  status: 'active',
  currency: 'USD',
  allCurrencies: true,
  matchPercent: '100',
  maxGrantAmount: '50',
  minDeposit: '10',
  terms: { wageringMultiplier: '1', expiryDays: 7, maxBet: '5' },
  requiresOptIn: false,
  ...overrides,
});

async function createOffer(overrides: Record<string, unknown> = {}): Promise<PromoOffer> {
  const res = await e2e.admin.post('/backoffice/promo/offers', offerBody(overrides));
  if (res.status !== 200) {
    throw new Error(`offer create failed (${res.status}): ${await res.text()}`);
  }
  const offer = PromoOfferSchema.parse(await res.json());
  created.push(offer.id);
  return offer;
}

async function deposit(scenario: DepositScenario, amount: string) {
  const res = await deliverWebhook(e2e, scenario.deposit({ amount }));
  expect(res.status).toBe(200);
}

async function depositInto(player: DepositScenario, other: DepositScenario, amount: string) {
  const address = await requestDepositAddress(player.client, other.currency, NETWORK);
  const res = await deliverWebhook(
    e2e,
    other.deposit({ amount, address, externalId: randomUUID(), txHash: `hash-${randomUUID()}` }),
  );
  expect(res.status).toBe(200);
}

const grantsOf = (userId: string, offerId: string) =>
  db()
    .select()
    .from(promoGrant)
    .where(and(eq(promoGrant.userId, userId), eq(promoGrant.offerId, offerId)));

describe('an all-currencies deposit offer', () => {
  it('grants each deposit in its own currency at the converted amounts, once per player', async () => {
    const offer = await createOffer();
    const halfUsd = await pricedPlayer('0.5');
    const twoUsd = await pricedPlayer('2');

    await deposit(halfUsd, '20');
    await deposit(twoUsd, '5');

    const [first] = await grantsOf(halfUsd.userId, offer.id);
    expect(first?.currency).toBe(halfUsd.currency);
    expect(moneyEquals(first?.grantedAmount ?? '0', '20')).toBe(true);
    expect(moneyEquals(first?.terms.maxBet ?? '0', '10')).toBe(true);
    expect(first?.terms.convertedFrom).toMatchObject({ currency: 'USD' });
    expect(moneyEquals(first?.terms.convertedFrom?.rate ?? '0', '2')).toBe(true);
    expect(moneyEquals(first?.terms.convertedFrom?.minDeposit ?? '0', '10')).toBe(true);
    expect(moneyEquals(first?.terms.convertedFrom?.maxGrantAmount ?? '0', '50')).toBe(true);

    const [second] = await grantsOf(twoUsd.userId, offer.id);
    expect(second?.currency).toBe(twoUsd.currency);
    expect(moneyEquals(second?.grantedAmount ?? '0', '5')).toBe(true);
    expect(moneyEquals(second?.terms.maxBet ?? '0', '2.5')).toBe(true);

    await depositInto(halfUsd, twoUsd, '50');
    expect(await grantsOf(halfUsd.userId, offer.id)).toHaveLength(1);
  });

  it('holds the converted minimum deposit, grant cap and max-bet bounds', async () => {
    const offer = await createOffer({
      terms: {
        wageringMultiplier: '1',
        expiryDays: 7,
        maxBetRate: '0.1',
        maxBetFloor: '1',
        maxBetCeiling: '5',
      },
    });
    const below = await pricedPlayer('0.5');
    const exact = await pricedPlayer('0.5');
    const large = await pricedPlayer('0.5');

    await deposit(below, '19.99');
    await deposit(exact, '20');
    await deposit(large, '500');

    expect(await grantsOf(below.userId, offer.id)).toHaveLength(0);
    const [atMinimum] = await grantsOf(exact.userId, offer.id);
    expect(moneyEquals(atMinimum?.grantedAmount ?? '0', '20')).toBe(true);
    const [capped] = await grantsOf(large.userId, offer.id);
    expect(moneyEquals(capped?.grantedAmount ?? '0', '100')).toBe(true);
    expect(moneyEquals(capped?.terms.maxBetRate ?? '0', '0.1')).toBe(true);
    expect(moneyEquals(capped?.terms.maxBetFloor ?? '0', '2')).toBe(true);
    expect(moneyEquals(capped?.terms.maxBetCeiling ?? '0', '10')).toBe(true);
  });

  it('refuses and audits the grant when the deposit currency has no rate', async () => {
    const offer = await createOffer();
    const unpriced = await pricedPlayer();
    await limitDepositsIn(unpriced);

    await deposit(unpriced, '1000');

    expect(await grantsOf(unpriced.userId, offer.id)).toHaveLength(0);
    const [audit] = await waitForAudit(e2e, 'promo.bonus.grant_refused', offer.id);
    expect(audit?.after).toMatchObject({
      userId: unpriced.userId,
      depositCurrency: unpriced.currency,
      unpricedCurrency: unpriced.currency,
      reason: 'no_exchange_rate',
    });
  });

  it('credits the deposit and refuses the grant when the stored rate is zero', async () => {
    const offer = await createOffer();
    const zeroRated = await pricedPlayer('0');
    await limitDepositsIn(zeroRated);

    await deposit(zeroRated, '1000');

    expect(moneyEquals(await balanceOf(e2e, zeroRated.userId, zeroRated.currency), '1000')).toBe(
      true,
    );
    expect(await grantsOf(zeroRated.userId, offer.id)).toHaveLength(0);
    const [audit] = await waitForAudit(e2e, 'promo.bonus.grant_refused', offer.id);
    expect(audit?.after).toMatchObject({
      userId: zeroRated.userId,
      depositCurrency: zeroRated.currency,
      unpricedCurrency: zeroRated.currency,
      reason: 'no_exchange_rate',
    });
  });

  it('refuses a deposit it would have to price at a zero stored rate, crediting nothing', async () => {
    const zeroRated = await pricedPlayer('0');

    const res = await deliverWebhook(e2e, zeroRated.deposit({ amount: '1000' }));

    expect(res.ok).toBe(false);
    expect(moneyEquals(await balanceOf(e2e, zeroRated.userId, zeroRated.currency), '0')).toBe(true);
  });

  it('credits the deposit and refuses the grant when a converted max bet rounds to zero', async () => {
    const offer = await createOffer({
      terms: { wageringMultiplier: '1', expiryDays: 7, maxBet: '0.000000000000000001' },
    });
    const player = await pricedPlayer('2');

    await deposit(player, '20');

    expect(await grantsOf(player.userId, offer.id)).toHaveLength(0);
    const [audit] = await waitForAudit(e2e, 'promo.bonus.grant_refused', offer.id);
    expect(audit?.after).toMatchObject({
      userId: player.userId,
      depositCurrency: player.currency,
      reason: 'unrepresentable_terms',
    });
  });

  it('counts an earlier qualifying deposit in any currency against a first-deposit offer', async () => {
    const earlier = await pricedPlayer('2');
    const later = await pricedPlayer('0.5');
    const smallEarlier = await pricedPlayer('2');
    await deposit(earlier, '5');
    await deposit(smallEarlier, '4.99');

    const offer = await createOffer({ rules: { firstDepositOnly: true } });
    const fresh = await pricedPlayer('0.5');
    await depositInto(earlier, later, '40');
    await depositInto(smallEarlier, later, '40');
    await deposit(fresh, '40');

    expect(await grantsOf(earlier.userId, offer.id)).toHaveLength(0);
    expect(await grantsOf(smallEarlier.userId, offer.id)).toHaveLength(1);
    expect(await grantsOf(fresh.userId, offer.id)).toHaveLength(1);
  });

  it('refuses a first-deposit grant while an earlier deposit currency has no rate', async () => {
    const player = await pricedPlayer('2');
    const priced = await pricedPlayer('0.5');
    await deposit(player, '5');
    await db().delete(exchangeRateQuote).where(eq(exchangeRateQuote.baseCurrency, player.currency));

    const offer = await createOffer({ rules: { firstDepositOnly: true } });
    await depositInto(player, priced, '40');

    expect(await grantsOf(player.userId, offer.id)).toHaveLength(0);
    const [audit] = await waitForAudit(e2e, 'promo.bonus.grant_refused', offer.id);
    expect(audit?.after).toMatchObject({
      userId: player.userId,
      depositCurrency: priced.currency,
      unpricedCurrency: player.currency,
      reason: 'no_exchange_rate',
    });
  });

  it('grants an opted-in player in the deposit currency and nobody who did not opt in', async () => {
    const offer = await createOffer({ requiresOptIn: true });
    const optedIn = await pricedPlayer('0.5');
    const bystander = await pricedPlayer('0.5');

    const listed = await optedIn.client.get('/promo/offers');
    expect(listed.status).toBe(200);
    const offers = PlayerOfferSchema.array().parse(await listed.json());
    expect(offers.find(({ id }) => id === offer.id)?.allCurrencies).toBe(true);
    expect((await optedIn.client.post(`/promo/offers/${offer.id}/opt-in`)).status).toBe(200);

    await deposit(optedIn, '30');
    await deposit(bystander, '30');

    const after = PlayerOfferSchema.array().parse(
      await (await optedIn.client.get('/promo/offers')).json(),
    );
    const accumulated = after.find(({ id }) => id === offer.id)?.accumulatedDeposit ?? '0';
    expect(moneyEquals(accumulated, '15')).toBe(true);

    const [grant] = await grantsOf(optedIn.userId, offer.id);
    expect(grant?.currency).toBe(optedIn.currency);
    expect(moneyEquals(grant?.grantedAmount ?? '0', '30')).toBe(true);
    expect(await grantsOf(bystander.userId, offer.id)).toHaveLength(0);
  });
});

describe('a single-currency deposit offer', () => {
  it('grants only on its own currency with no conversion', async () => {
    const own = await pricedPlayer('0.5');
    const other = await pricedPlayer('0.5');
    const offer = await createOffer({ currency: own.currency, allCurrencies: false });
    expect(offer.allCurrencies).toBe(false);

    await deposit(own, '10');
    await deposit(other, '1000');

    const [grant] = await grantsOf(own.userId, offer.id);
    expect(grant?.currency).toBe(own.currency);
    expect(moneyEquals(grant?.grantedAmount ?? '0', '10')).toBe(true);
    expect(moneyEquals(grant?.terms.maxBet ?? '0', '5')).toBe(true);
    expect(grant?.terms.convertedFrom).toBeUndefined();
    expect(await grantsOf(other.userId, offer.id)).toHaveLength(0);
  });
});

describe('admin all-currencies offers', () => {
  it('stores, lists and publishes the all-currencies state', async () => {
    const offer = await createOffer();
    expect(offer).toMatchObject({ currency: 'USD', allCurrencies: true });

    const listed = await e2e.admin.get('/backoffice/promo/offers');
    expect(listed.status).toBe(200);
    const all = PromoOfferSchema.array().parse(await listed.json());
    expect(all.find(({ id }) => id === offer.id)?.allCurrencies).toBe(true);

    const published = await e2e.app.app.request('/promo/offers/public');
    expect(published.status).toBe(200);
    const visible = PublicOfferSchema.array().parse(await published.json());
    expect(visible.find(({ id }) => id === offer.id)?.allCurrencies).toBe(true);
  });

  it('defaults to a single currency when the flag is left out', async () => {
    const { allCurrencies: _omitted, ...body } = offerBody({ currency: 'EUR' });
    const res = await e2e.admin.post('/backoffice/promo/offers', body);
    expect(res.status).toBe(200);
    const offer = PromoOfferSchema.parse(await res.json());
    created.push(offer.id);
    expect(offer.allCurrencies).toBe(false);

    const switched = await e2e.admin.patch(`/backoffice/promo/offers/${offer.id}`, {
      allCurrencies: true,
    });
    expect(switched.status).toBe(422);

    const moved = await e2e.admin.patch(`/backoffice/promo/offers/${offer.id}`, {
      currency: 'USD',
      allCurrencies: true,
    });
    expect(moved.status).toBe(200);
    expect(PromoOfferSchema.parse(await moved.json()).allCurrencies).toBe(true);
  });

  it('refuses amounts stated in a currency other than USD', async () => {
    const res = await e2e.admin.post(
      '/backoffice/promo/offers',
      offerBody({ currency: 'EUR', allCurrencies: true }),
    );
    expect(res.status).toBe(422);
  });

  it('refuses to change the all-currencies state once a player opted in', async () => {
    const offer = await createOffer({ requiresOptIn: true });
    const player = await pricedPlayer('0.5');
    expect((await player.client.post(`/promo/offers/${offer.id}/opt-in`)).status).toBe(200);

    const res = await e2e.admin.patch(`/backoffice/promo/offers/${offer.id}`, {
      allCurrencies: false,
    });
    expect(res.status).toBe(409);
  });

  it('refuses funds rounded below full precision on an all-currencies offer', async () => {
    const res = await e2e.admin.post(
      '/backoffice/promo/offers',
      offerBody({
        terms: { wageringMultiplier: '1', expiryDays: 7, maxBet: '5', funds: { decimals: 2 } },
      }),
    );
    expect(res.status).toBe(422);
  });
});

describe('player-facing offer terms', () => {
  it('publishes the expiry and max-bet terms in the offer currency', async () => {
    const offer = await createOffer();

    const res = await e2e.app.app.request('/promo/offers/public');
    expect(res.status).toBe(200);
    const visible = PublicOfferSchema.array()
      .parse(await res.json())
      .find(({ id }) => id === offer.id);
    expect(visible).toMatchObject({
      currency: 'USD',
      expiryDays: 7,
      maxBet: '5',
      maxBetRate: null,
      maxBetFloor: null,
      maxBetCeiling: null,
    });
  });

  it('shows the player the unconverted max bet on the list and the opt-in', async () => {
    const offer = await createOffer({ requiresOptIn: true });
    const player = await pricedPlayer('0.5');

    const listed = await player.client.get('/promo/offers');
    expect(listed.status).toBe(200);
    const fromList = PlayerOfferSchema.array()
      .parse(await listed.json())
      .find(({ id }) => id === offer.id);
    expect(fromList).toMatchObject({ currency: 'USD', expiryDays: 7, maxBet: '5' });

    const optedIn = await player.client.post(`/promo/offers/${offer.id}/opt-in`);
    expect(optedIn.status).toBe(200);
    expect(PlayerOfferSchema.parse(await optedIn.json())).toMatchObject({
      id: offer.id,
      currency: 'USD',
      expiryDays: 7,
      maxBet: '5',
      optedIn: true,
    });
  });

  it('refuses the player offer list without a session', async () => {
    await createOffer({ requiresOptIn: true });

    const res = await e2e.app.app.request('/promo/offers');
    expect(res.status).toBe(401);
  });

  it('keeps admin-only terms out of the public and player offers', async () => {
    const offer = await createOffer({
      terms: {
        wageringMultiplier: '1',
        expiryDays: 7,
        maxBet: '5',
        maxBetExemptProducts: ['live-casino'],
        maxWinMultiplier: '10',
        excludedProducts: ['casino'],
        allowPlayerForfeit: true,
      },
    });
    const player = await pricedPlayer('0.5');
    const RawOffersSchema = z.array(z.looseObject({ id: UuidSchema }));

    const published = await e2e.app.app.request('/promo/offers/public');
    expect(published.status).toBe(200);
    const publicView = RawOffersSchema.parse(await published.json()).find(
      ({ id }) => id === offer.id,
    );

    const listed = await player.client.get('/promo/offers');
    expect(listed.status).toBe(200);
    const playerView = RawOffersSchema.parse(await listed.json()).find(({ id }) => id === offer.id);

    for (const view of [publicView, playerView]) {
      expect(view).toBeDefined();
      for (const key of [
        'terms',
        'weightProfileId',
        'funds',
        'maxWinMultiplier',
        'excludedProducts',
        'maxBetExemptProducts',
        'allowPlayerForfeit',
        'rules',
        'status',
      ]) {
        expect(view).not.toHaveProperty(key);
      }
    }
  });
});
