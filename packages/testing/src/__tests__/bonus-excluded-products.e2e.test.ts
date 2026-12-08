import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BONUS_GRANTS, LEDGER_API_V1 } from '@openora/core/contracts';
import { DRIZZLE, findOneOrThrow, loadExtensions, moneyEquals } from '@openora/core/server';
import { game, gameProvider, ledgerGame } from '@openora/core/casino/schema/gaming';
import { promoGrant, promoWeight, promoWeightProfile } from '@openora/core/promo/schema/bonus';
import { wallet, walletBalance } from '@openora/core/wallet/schema';
import { bootE2e, closeE2e, registerEligiblePlayer, type E2e } from '../index.js';

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-bonus-excluded-config',
        path: fileURLToPath(
          new URL('./support/test-bonus-excluded-config-plugin.ts', import.meta.url),
        ),
      },
    ],
  });
}, 120_000);

afterAll(() => closeE2e(e2e));

const pg = () => e2e.app.container.get(DRIZZLE).db;

async function seedRound(realAmount: string) {
  const { userId } = await registerEligiblePlayer(e2e, 'excl');
  const providerName = `studio-${randomUUID()}`;
  const provider = findOneOrThrow(
    await pg()
      .insert(gameProvider)
      .values({ slug: providerName, name: 'Studio', isActive: true })
      .returning(),
    new Error('Missing seeded provider'),
  );
  const row = findOneOrThrow(
    await pg()
      .insert(game)
      .values({
        reviewStatus: 'approved',
        name: 'Game',
        slug: `game-${randomUUID()}`,
        providerId: provider.id,
        aggregator: 'direct',
        isActive: true,
        wagerProduct: 'casino',
        rtp: '0.96',
      })
      .returning(),
    new Error('Missing seeded game'),
  );
  await pg().insert(ledgerGame).values({
    gameId: row.id,
    providerId: provider.id,
    gameType: row.gameType,
    wagerProduct: 'casino',
    rtp: '0.96',
    version: 1,
  });
  const owned = findOneOrThrow(
    await pg().insert(wallet).values({ userId, currency: 'USD' }).returning(),
    new Error('Missing seeded wallet'),
  );
  await pg()
    .insert(walletBalance)
    .values({ walletId: owned.id, currency: 'USD', amount: realAmount });
  const profile = findOneOrThrow(
    await pg().insert(promoWeightProfile).values({ name: randomUUID() }).returning(),
    new Error('Missing seeded weight profile'),
  );
  await pg().insert(promoWeight).values({
    profileId: profile.id,
    scope: 'product',
    scopeRef: 'casino',
    contributionPercent: '100',
  });
  const outcome = await pg().transaction((tx) =>
    e2e.app.container.get(BONUS_GRANTS).grant(tx, {
      userId,
      currency: 'USD',
      amount: '10',
      source: 'deposit',
      sourceRef: randomUUID(),
      actor: { type: 'system' },
      terms: { wageringMultiplier: '2', expiryDays: 30, weightProfileId: profile.id },
    }),
  );
  if (!outcome.ok) {
    throw new Error(`grant refused: ${outcome.reason}`);
  }
  const base = {
    providerName,
    userId,
    gameId: row.id,
    currency: 'USD',
  };
  return {
    base,
    bonus: async () =>
      findOneOrThrow(
        await pg().select().from(promoGrant).where(eq(promoGrant.id, outcome.grantId)),
        new Error('Missing grant row'),
      ).bonusBalance,
    real: async () =>
      findOneOrThrow(
        await pg().select().from(walletBalance).where(eq(walletBalance.walletId, owned.id)),
        new Error('Missing wallet balance'),
      ).amount,
  };
}

describe('operator bonus-excluded products on the booted app', () => {
  it('refuses a casino stake the bonus would have to cover and moves nothing', async () => {
    const ledger = e2e.app.container.get(LEDGER_API_V1);
    const { base, bonus, real } = await seedRound('5');
    const reply = await ledger.bet({
      ...base,
      externalRoundId: randomUUID(),
      amount: '8',
      providerRefId: randomUUID(),
    });
    expect(reply).toMatchObject({ status: 'refused', reason: 'insufficient_funds' });
    expect(moneyEquals(await real(), '5')).toBe(true);
    expect(moneyEquals(await bonus(), '10')).toBe(true);
  });

  it('pays a casino stake from real money, replays once, and credits the win to real', async () => {
    const ledger = e2e.app.container.get(LEDGER_API_V1);
    const { base, bonus, real } = await seedRound('10');
    const round = { ...base, externalRoundId: randomUUID() };
    const bet = { ...round, amount: '4', providerRefId: randomUUID() };
    expect(await ledger.bet(bet)).toMatchObject({ status: 'applied' });
    expect(await ledger.bet(bet)).toMatchObject({ status: 'replayed' });
    expect(moneyEquals(await real(), '6')).toBe(true);
    expect(
      await ledger.win({ ...round, amount: '9', providerRefId: randomUUID(), isFinal: true }),
    ).toMatchObject({ status: 'applied' });
    expect(moneyEquals(await real(), '15')).toBe(true);
    expect(moneyEquals(await bonus(), '10')).toBe(true);
  });
});
