import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { definePlatformConfig, type WagerProduct } from '@openora/core/contracts';
import { findOneOrThrow, moneyEquals } from '@openora/core/server';
import { createCasinoLedger, seedCasinoRound } from '../../../testing/casino-ledger-harness.js';
import { createTestDb, type TestDb } from '../../../testing/real-infra.js';
import { promoGrant, promoWeight, promoWeightProfile } from '../schema/index.js';

let db: TestDb;
let plain: ReturnType<typeof createCasinoLedger>;

beforeAll(async () => {
  db = await createTestDb();
  plain = createCasinoLedger(db);
});

afterAll(async () => db?.drop());

const ledgerExcluding = (excludedProducts: WagerProduct[]) =>
  createCasinoLedger(db, {
    config: definePlatformConfig({ promo: { bonus: { excludedProducts } } }),
  });

async function grantFor(userId: string, excludedProducts?: WagerProduct[]) {
  const { db: pg } = db.drizzle;
  const profile = findOneOrThrow(
    await pg.insert(promoWeightProfile).values({ name: randomUUID() }).returning(),
    new Error('Missing seeded weight profile'),
  );
  await pg.insert(promoWeight).values(
    (['casino', 'live-casino', 'pvp', 'sportsbook'] as const).map((product) => ({
      profileId: profile.id,
      scope: 'product' as const,
      scopeRef: product,
      contributionPercent: '100',
    })),
  );
  const outcome = await pg.transaction((tx) =>
    plain.grants.grant(tx, {
      userId,
      currency: 'USD',
      amount: '10',
      source: 'deposit',
      sourceRef: randomUUID(),
      actor: { type: 'system' },
      terms: {
        wageringMultiplier: '2',
        expiryDays: 30,
        weightProfileId: profile.id,
        ...(excludedProducts ? { excludedProducts } : {}),
      },
    }),
  );
  if (!outcome.ok) {
    throw new Error('Grant refused: ' + outcome.reason);
  }
  const { grantId } = outcome;
  return async () =>
    findOneOrThrow(
      await pg.select().from(promoGrant).where(eq(promoGrant.id, grantId)),
      new Error('Missing grant row'),
    );
}

const real = async (balance: () => Promise<string | undefined>) => (await balance()) ?? 'missing';

describe('bonus-excluded products after the stake', () => {
  it('credits a win on an excluded-product stake to real money, never to the bonus bucket', async () => {
    const ledger = ledgerExcluding(['casino']);
    const { base, balance } = await seedCasinoRound(db, '10');
    const bonusOf = await grantFor(base.userId);
    const round = { ...base, externalRoundId: randomUUID() };
    expect(
      await ledger.api.bet({ ...round, amount: '4', providerRefId: randomUUID() }),
    ).toMatchObject({ status: 'applied' });
    expect(
      await ledger.api.win({ ...round, amount: '9', providerRefId: randomUUID(), isFinal: true }),
    ).toMatchObject({ status: 'applied' });
    expect(moneyEquals(await real(balance), '15')).toBe(true);
    expect(moneyEquals((await bonusOf()).bonusBalance, '10')).toBe(true);
  });

  it('reverses an excluded-product stake back to real money once, leaving the bonus untouched', async () => {
    const ledger = ledgerExcluding(['casino']);
    const { base, balance } = await seedCasinoRound(db, '10');
    const bonusOf = await grantFor(base.userId);
    const bet = { ...base, amount: '4', providerRefId: randomUUID() };
    expect(await ledger.api.bet(bet)).toMatchObject({ status: 'applied' });
    expect(moneyEquals(await real(balance), '6')).toBe(true);
    const reverse = {
      providerName: base.providerName,
      userId: base.userId,
      gameId: base.gameId,
      currency: base.currency,
      externalRoundId: base.externalRoundId,
      targetRefId: bet.providerRefId,
      providerRefId: randomUUID(),
    };
    expect(await ledger.api.reverse(reverse)).toMatchObject({ status: 'applied' });
    expect(await ledger.api.reverse(reverse)).toMatchObject({ status: 'replayed' });
    expect(moneyEquals(await real(balance), '10')).toBe(true);
    expect(moneyEquals((await bonusOf()).bonusBalance, '10')).toBe(true);
  });

  it('applies the setting to every grant: refuses when no grant may be spent, even if one has no terms exclusion', async () => {
    const ledger = ledgerExcluding(['casino']);
    const { base, balance, moves } = await seedCasinoRound(db, '1');
    const termsExcluded = await grantFor(base.userId, ['casino']);
    const open = await grantFor(base.userId);
    expect(
      await ledger.api.bet({
        ...base,
        externalRoundId: randomUUID(),
        amount: '5',
        providerRefId: randomUUID(),
      }),
    ).toMatchObject({ status: 'refused', reason: 'insufficient_funds' });
    expect(await moves()).toEqual([]);
    expect(moneyEquals(await real(balance), '1')).toBe(true);
    expect(moneyEquals((await termsExcluded()).bonusBalance, '10')).toBe(true);
    expect(moneyEquals((await open()).bonusBalance, '10')).toBe(true);
  });

  it('with sportsbook listed, a casino stake still spends bonus', async () => {
    const ledger = ledgerExcluding(['sportsbook']);
    const { base, balance } = await seedCasinoRound(db, '5');
    const bonusOf = await grantFor(base.userId);
    expect(
      await ledger.api.bet({
        ...base,
        externalRoundId: randomUUID(),
        amount: '8',
        providerRefId: randomUUID(),
      }),
    ).toMatchObject({ status: 'applied' });
    expect(moneyEquals(await real(balance), '0')).toBe(true);
    expect(moneyEquals((await bonusOf()).bonusBalance, '7')).toBe(true);
  });

  it('replaying an excluded-product stake moves real money once', async () => {
    const ledger = ledgerExcluding(['casino']);
    const { base, balance, moves } = await seedCasinoRound(db, '10');
    await grantFor(base.userId);
    const bet = { ...base, amount: '4', providerRefId: randomUUID() };
    expect(await ledger.api.bet(bet)).toMatchObject({ status: 'applied' });
    expect(await ledger.api.bet(bet)).toMatchObject({ status: 'replayed' });
    expect(await moves()).toHaveLength(1);
    expect(moneyEquals(await real(balance), '6')).toBe(true);
  });
});
