import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BONUS_GRANTS,
  LEDGER_API_V1,
  PLATFORM_CONFIG,
  resolvePromoConfig,
} from '@openora/core/contracts';
import { DRIZZLE, loadExtensions, moneyEquals } from '@openora/core/server';
import { game, gameProvider, ledgerGame } from '@openora/core/casino/schema/gaming';
import { promoGrant, promoWeight, promoWeightProfile } from '@openora/core/promo/schema/bonus';
import { ledgerPlayEligibility, wallet, walletBalance } from '@openora/core/wallet/schema';
import { bootE2e, closeE2e, registerAndMaterializePlayer, type E2e } from '../index.js';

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
  const { userId } = await registerAndMaterializePlayer(e2e.app, {
    email: `excl-${randomUUID()}@e2e.test`,
  });
  const providerName = `studio-${randomUUID()}`;
  const [provider] = await pg()
    .insert(gameProvider)
    .values({ slug: providerName, name: 'Studio', isActive: true })
    .returning();
  const [row] = await pg()
    .insert(game)
    .values({
      reviewStatus: 'approved',
      name: 'Game',
      slug: `game-${randomUUID()}`,
      providerId: provider!.id,
      aggregator: 'direct',
      isActive: true,
      wagerProduct: 'casino',
      rtp: '0.96',
    })
    .returning();
  await pg().insert(ledgerGame).values({
    gameId: row!.id,
    providerId: provider!.id,
    gameType: row!.gameType,
    wagerProduct: 'casino',
    rtp: '0.96',
    version: 1,
  });
  await pg()
    .insert(ledgerPlayEligibility)
    .values({
      userId,
      rgBlocked: false,
      isActive: true,
      banned: false,
      status: 'active',
      version: 1,
    })
    .onConflictDoNothing();
  const [owned] = await pg().insert(wallet).values({ userId, currency: 'USD' }).returning();
  await pg()
    .insert(walletBalance)
    .values({ walletId: owned!.id, currency: 'USD', amount: realAmount });
  const [profile] = await pg()
    .insert(promoWeightProfile)
    .values({ name: randomUUID() })
    .returning();
  await pg().insert(promoWeight).values({
    profileId: profile!.id,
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
      terms: { wageringMultiplier: '2', expiryDays: 30, weightProfileId: profile!.id },
    }),
  );
  if (!outcome.ok) {
    throw new Error(`grant refused: ${outcome.reason}`);
  }
  const base = {
    providerName,
    userId,
    gameId: row!.id,
    currency: 'USD',
  };
  return {
    base,
    bonus: async () =>
      (await pg().select().from(promoGrant).where(eq(promoGrant.id, outcome.grantId)))[0]!
        .bonusBalance,
    real: async () =>
      (await pg().select().from(walletBalance).where(eq(walletBalance.walletId, owned!.id)))[0]!
        .amount,
  };
}

describe('operator bonus-excluded products on the booted app', () => {
  it('reads the operator setting from the loaded platform config', () => {
    const config = e2e.app.container.get(PLATFORM_CONFIG);
    expect(resolvePromoConfig(config).bonus.excludedProducts).toEqual(['casino']);
  });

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
