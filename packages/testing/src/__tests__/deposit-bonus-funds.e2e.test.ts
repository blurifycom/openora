import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DRIZZLE, moneyEquals } from '@openora/core/server';
import { promoGrant } from '@openora/core/promo/schema/bonus';
import { PromoOfferSchema, type PromoOffer } from '@openora/core/promo/contracts/bonus';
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

const singleSlotConfig = {
  id: 'testing-bonus-single-slot-config',
  path: fileURLToPath(new URL('../test-bonus-single-slot-config-plugin.ts', import.meta.url)),
};

beforeAll(async () => {
  e2e = await bootWalletE2e([singleSlotConfig]);
}, 120_000);

afterAll(() => closeWalletE2e(e2e));

const db = () => e2e.app.container.get(DRIZZLE).db;

const offerBody = (currency: string, overrides: Record<string, unknown> = {}) => ({
  key: `funds-${randomUUID().slice(0, 8)}`,
  name: 'Deposit match',
  status: 'active',
  currency,
  allCurrencies: false,
  matchPercent: '100',
  maxGrantAmount: '1000',
  minDeposit: '10',
  terms: {
    wageringMultiplier: '5',
    expiryDays: 7,
    funds: { rolloverBase: 'bonus_plus_linked', existingBalance: 'locked' },
  },
  requiresOptIn: false,
  ...overrides,
});

async function createOffer(currency: string, overrides: Record<string, unknown> = {}) {
  const res = await e2e.admin.post('/backoffice/promo/offers', offerBody(currency, overrides));
  expect(res.status, await res.clone().text()).toBe(200);
  return PromoOfferSchema.parse(await res.json());
}

async function deposit(scenario: DepositScenario, amount: string) {
  const res = await deliverWebhook(e2e, scenario.deposit({ amount }));
  expect(res.status).toBe(200);
}

const grantsOf = (userId: string, offerId: PromoOffer['id']) =>
  db()
    .select()
    .from(promoGrant)
    .where(and(eq(promoGrant.userId, userId), eq(promoGrant.offerId, offerId)));

async function onlyGrantOf(userId: string, offerId: PromoOffer['id']) {
  const grants = await grantsOf(userId, offerId);
  const [grant] = grants;
  if (grants.length !== 1 || grant === undefined) {
    throw new Error(`expected one grant for the offer, found ${grants.length}`);
  }
  return grant;
}

describe('deposit bonus funds split', () => {
  it('splits a 1,500 deposit at 100% with a 1,000 cap into 1,000 bonus, 1,000 linked and 500 unlinked cash', async () => {
    const player = await newDepositScenario(e2e);
    const offer = await createOffer(player.currency);

    await deposit(player, '1500');

    const grant = await onlyGrantOf(player.userId, offer.id);
    expect(moneyEquals(grant.bonusBalance, '1000')).toBe(true);
    expect(moneyEquals(grant.linkedCash, '1000')).toBe(true);
    expect(moneyEquals(grant.unlinkedCash, '500')).toBe(true);
    expect(moneyEquals(grant.wageringRequired, '10000')).toBe(true);
    expect(moneyEquals(await balanceOf(e2e, player.userId, player.currency), '1500')).toBe(true);
  });
});

describe('deposit bonus opt-in slot', () => {
  it('refuses a second deposit-bonus opt-in while one is active', async () => {
    const player = await newDepositScenario(e2e);
    const first = await createOffer(player.currency, { requiresOptIn: true });
    const second = await createOffer(player.currency, { requiresOptIn: true });
    expect((await player.client.post(`/promo/offers/${first.id}/opt-in`)).status).toBe(200);
    await deposit(player, '100');
    expect((await onlyGrantOf(player.userId, first.id)).status).toBe('active');

    const refused = await player.client.post(`/promo/offers/${second.id}/opt-in`);

    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ data: { code: 'BONUS_SLOT_TAKEN' } });
    expect(await grantsOf(player.userId, second.id)).toHaveLength(0);
  });
});

describe('deposit under the offer minimum', () => {
  it('credits the deposit as cash and creates no bonus grant', async () => {
    const player = await newDepositScenario(e2e);
    await createOffer(player.currency, { minDeposit: '20' });

    await deposit(player, '19');

    expect(moneyEquals(await balanceOf(e2e, player.userId, player.currency), '19')).toBe(true);
    expect(
      await db().select().from(promoGrant).where(eq(promoGrant.userId, player.userId)),
    ).toEqual([]);
  });
});

describe('deposit grant terms', () => {
  it('keeps the terms a deposit grant was made under when the offer is edited afterwards', async () => {
    const player = await newDepositScenario(e2e);
    const offer = await createOffer(player.currency, {
      requiresOptIn: true,
      matchPercent: '50',
      maxGrantAmount: '500',
      terms: { wageringMultiplier: '4', expiryDays: 7 },
    });
    expect((await player.client.post(`/promo/offers/${offer.id}/opt-in`)).status).toBe(200);
    await deposit(player, '100');

    const granted = await onlyGrantOf(player.userId, offer.id);
    expect(moneyEquals(granted.grantedAmount, '50')).toBe(true);
    expect(moneyEquals(granted.wageringRequired, '200')).toBe(true);

    const edited = await e2e.admin.patch(`/backoffice/promo/offers/${offer.id}`, {
      terms: { wageringMultiplier: '9', expiryDays: 7 },
    });
    expect(edited.status).toBe(200);

    const after = await onlyGrantOf(player.userId, offer.id);
    expect(moneyEquals(after.wageringRequired, '200')).toBe(true);
    expect(moneyEquals(after.terms.wageringMultiplier, '4')).toBe(true);
  });
});
