import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { definePlatformConfig, type WagerProduct } from '@openora/core/contracts';
import { auditOutbox, findOneOrThrow, moneyEquals } from '@openora/core/server';
import { createCasinoLedger, seedCasinoRound } from '../../../testing/casino-ledger-harness.js';
import { createTestDb, type TestDb } from '../../../testing/real-infra.js';
import { promoGrant, promoGrantEntry, promoWeight, promoWeightProfile } from '../schema/index.js';
import {
  GrantLifecycleService,
  GrantNotForfeitableError,
} from '../service/grant-lifecycle.service.js';

let db: TestDb;
let harness: ReturnType<typeof createCasinoLedger>;

beforeAll(async () => {
  db = await createTestDb();
  harness = createCasinoLedger(db);
});

afterAll(async () => db?.drop());

function ledgerExcluding(excludedProducts: WagerProduct[]) {
  return createCasinoLedger(db, {
    config: definePlatformConfig({ promo: { bonus: { excludedProducts } } }),
  });
}

async function grantFor(
  userId: string,
  { excludedProducts, maxBet }: { excludedProducts?: WagerProduct[]; maxBet?: string } = {},
) {
  const { db: pg } = db.drizzle;
  const profile = findOneOrThrow(
    await pg.insert(promoWeightProfile).values({ name: randomUUID() }).returning(),
    new Error('Missing seeded weight profile'),
  );
  await pg.insert(promoWeight).values(
    (['casino', 'live-casino', 'pvp'] as const).map((product) => ({
      profileId: profile.id,
      scope: 'product' as const,
      scopeRef: product,
      contributionPercent: '100',
    })),
  );
  const outcome = await pg.transaction((tx) =>
    harness.grants.grant(tx, {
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
        ...(maxBet ? { maxBet } : {}),
      },
    }),
  );
  if (!outcome.ok) {
    throw new Error('Grant refused: ' + outcome.reason);
  }
  const { grantId } = outcome;
  return {
    grantId,
    row: async () =>
      findOneOrThrow(
        await pg.select().from(promoGrant).where(eq(promoGrant.id, grantId)),
        new Error('Missing grant row'),
      ),
    entries: () => pg.select().from(promoGrantEntry).where(eq(promoGrantEntry.grantId, grantId)),
  };
}

describe('bonus ledger', () => {
  it('records the grant and converts it once when concurrent rounds finish the requirement', async () => {
    const { base, balance } = await seedCasinoRound(db, '100');
    const grant = await grantFor(base.userId);
    const { wageringRequired } = await grant.row();
    expect(moneyEquals(wageringRequired, '20')).toBe(true);
    expect((await grant.entries()).map(({ type }) => type)).toEqual(['grant']);
    const audit = await db.drizzle.db
      .select()
      .from(auditOutbox)
      .where(
        and(
          sql`${auditOutbox.entry}->>'action' = 'promo.bonus.granted'`,
          sql`${auditOutbox.entry}->>'resourceId' = ${grant.grantId}`,
        ),
      );
    expect(audit).toHaveLength(1);

    const rounds = [base, { ...base, externalRoundId: randomUUID() }];
    for (const round of rounds) {
      expect(
        await harness.api.bet({
          ...round,
          amount: '20',
          providerRefId: randomUUID(),
        }),
      ).toMatchObject({ status: 'applied' });
    }
    expect(moneyEquals(await balance(), '60')).toBe(true);
    expect(moneyEquals((await grant.row()).bonusBalance, '10')).toBe(true);
    await Promise.all(rounds.map((round) => harness.api.closeRound(round)));
    expect((await grant.row()).status).toBe('completed');
    expect((await grant.entries()).filter(({ type }) => type === 'convert')).toHaveLength(1);
    expect(moneyEquals(await balance(), '70')).toBe(true);
    const lifecycle = new GrantLifecycleService(db.drizzle, harness.audit, harness.events, {
      isRestricted: async () => true,
    });
    await expect(
      lifecycle.forfeit({
        grantId: grant.grantId,
        reason: 'self_exclusion',
        note: 'Account restricted after conversion',
      }),
    ).rejects.toBeInstanceOf(GrantNotForfeitableError);
    expect((await grant.row()).status).toBe('completed');
    expect((await grant.entries()).filter(({ type }) => type === 'forfeit')).toEqual([]);
    expect(moneyEquals(await balance(), '70')).toBe(true);
  });

  it('does not draw from an active bonus to pay for an excluded product', async () => {
    const { base, balance, moves } = await seedCasinoRound(db, '1');
    const grant = await grantFor(base.userId, { excludedProducts: ['casino'] });
    expect(
      await harness.api.bet({
        ...base,
        amount: '2',
        providerRefId: randomUUID(),
      }),
    ).toMatchObject({ status: 'refused', reason: 'insufficient_funds' });
    expect(await moves()).toEqual([]);
    expect(moneyEquals(await balance(), '1')).toBe(true);
    expect(moneyEquals((await grant.row()).bonusBalance, '10')).toBe(true);
  });

  it('forfeits an excluded player’s grants once even when the job is redelivered', async () => {
    const { base, balance } = await seedCasinoRound(db, '100');
    const grant = await grantFor(base.userId);
    const lifecycle = new GrantLifecycleService(db.drizzle, harness.audit, harness.events, {
      isRestricted: async () => true,
    });
    const replies = await Promise.all([
      lifecycle.forfeitAllFor(base.userId, 'self_exclusion'),
      lifecycle.forfeitAllFor(base.userId, 'self_exclusion'),
    ]);
    expect(replies.flat()).toHaveLength(1);
    expect((await grant.row()).status).toBe('forfeited');
    expect(moneyEquals((await grant.row()).bonusBalance, '0')).toBe(true);
    expect((await grant.entries()).map(({ type }) => type).sort()).toEqual(['forfeit', 'grant']);
    expect(moneyEquals(await balance(), '100')).toBe(true);
  });
});

describe('operator-wide bonus-excluded products', () => {
  const stake = async (
    ledger: ReturnType<typeof createCasinoLedger>,
    base: Awaited<ReturnType<typeof seedCasinoRound>>['base'],
    amount: string,
  ) =>
    ledger.api.bet({
      ...base,
      externalRoundId: randomUUID(),
      amount,
      providerRefId: randomUUID(),
    });

  it('refuses a stake the bonus would have to cover when the setting excludes the product', async () => {
    const excludingCasino = ledgerExcluding(['casino']);
    const { base, balance, moves } = await seedCasinoRound(db, '0');
    const grant = await grantFor(base.userId);
    expect(await stake(excludingCasino, base, '2')).toMatchObject({
      status: 'refused',
      reason: 'insufficient_funds',
    });
    expect(await moves()).toEqual([]);
    expect(moneyEquals(await balance(), '0')).toBe(true);
    expect(moneyEquals((await grant.row()).bonusBalance, '10')).toBe(true);
  });

  it('does not take a partial debit from real money when real cannot cover the stake', async () => {
    const excludingCasino = ledgerExcluding(['casino']);
    const { base, balance, moves } = await seedCasinoRound(db, '5');
    const grant = await grantFor(base.userId);
    expect(await stake(excludingCasino, base, '8')).toMatchObject({
      status: 'refused',
      reason: 'insufficient_funds',
    });
    expect(await moves()).toEqual([]);
    expect(moneyEquals(await balance(), '5')).toBe(true);
    expect(moneyEquals((await grant.row()).bonusBalance, '10')).toBe(true);
    expect((await grant.entries()).map(({ type }) => type)).toEqual(['grant']);
  });

  it('still spends bonus in a product the setting does not list', async () => {
    const excludingPvp = ledgerExcluding(['pvp']);
    const { base, balance } = await seedCasinoRound(db, '5');
    const grant = await grantFor(base.userId);
    expect(await stake(excludingPvp, base, '8')).toMatchObject({ status: 'applied' });
    expect(moneyEquals(await balance(), '0')).toBe(true);
    expect(moneyEquals((await grant.row()).bonusBalance, '7')).toBe(true);
  });

  it('excludes a product listed by either the grant terms or the setting', async () => {
    const excludingPvp = ledgerExcluding(['pvp']);
    for (const product of ['casino', 'pvp'] as const) {
      const { base, balance, moves } = await seedCasinoRound(db, '5', product);
      const grant = await grantFor(base.userId, { excludedProducts: ['casino'] });
      expect(await stake(excludingPvp, base, '8')).toMatchObject({
        status: 'refused',
        reason: 'insufficient_funds',
      });
      expect(await moves()).toEqual([]);
      expect(moneyEquals(await balance(), '5')).toBe(true);
      expect(moneyEquals((await grant.row()).bonusBalance, '10')).toBe(true);
    }
    const { base, balance } = await seedCasinoRound(db, '5', 'live-casino');
    const grant = await grantFor(base.userId, { excludedProducts: ['casino'] });
    expect(await stake(excludingPvp, base, '8')).toMatchObject({ status: 'applied' });
    expect(moneyEquals(await balance(), '0')).toBe(true);
    expect(moneyEquals((await grant.row()).bonusBalance, '7')).toBe(true);
  });

  it('spends real then bonus when no setting is configured', async () => {
    const { base, balance } = await seedCasinoRound(db, '5');
    const grant = await grantFor(base.userId);
    expect(await stake(harness, base, '8')).toMatchObject({ status: 'applied' });
    expect(moneyEquals(await balance(), '0')).toBe(true);
    expect(moneyEquals((await grant.row()).bonusBalance, '7')).toBe(true);
  });

  it('applies the setting to a grant stored before it was configured, without rewriting the grant', async () => {
    const { base, balance, moves } = await seedCasinoRound(db, '0');
    const grant = await grantFor(base.userId);
    const excludingCasino = ledgerExcluding(['casino']);
    expect(await stake(excludingCasino, base, '2')).toMatchObject({
      status: 'refused',
      reason: 'insufficient_funds',
    });
    expect(await moves()).toEqual([]);
    expect(moneyEquals(await balance(), '0')).toBe(true);
    const row = await grant.row();
    expect(moneyEquals(row.bonusBalance, '10')).toBe(true);
    expect(row.terms.excludedProducts).toBeUndefined();
  });

  it('pays an excluded-product stake from real money and still counts it toward wagering', async () => {
    const excludingCasino = ledgerExcluding(['casino']);
    const { base, balance } = await seedCasinoRound(db, '10');
    const grant = await grantFor(base.userId);
    const round = { ...base, externalRoundId: randomUUID() };
    expect(
      await excludingCasino.api.bet({ ...round, amount: '4', providerRefId: randomUUID() }),
    ).toMatchObject({ status: 'applied' });
    expect(moneyEquals(await balance(), '6')).toBe(true);
    expect(moneyEquals((await grant.row()).bonusBalance, '10')).toBe(true);
    await excludingCasino.api.closeRound(round);
    expect(moneyEquals((await grant.row()).wageringProgress, '4')).toBe(true);
  });

  it('keeps enforcing the grant max bet on an excluded product', async () => {
    const excludingCasino = ledgerExcluding(['casino']);
    const { base, balance, moves } = await seedCasinoRound(db, '10');
    const grant = await grantFor(base.userId, { maxBet: '1' });
    expect(await stake(excludingCasino, base, '3')).toMatchObject({
      status: 'refused',
      reason: 'max_bet_exceeded',
    });
    expect(await moves()).toEqual([]);
    expect(moneyEquals(await balance(), '10')).toBe(true);
    expect(moneyEquals((await grant.row()).bonusBalance, '10')).toBe(true);
  });

  it('lets only one of two concurrent excluded-product stakes through when real covers one', async () => {
    const excludingCasino = ledgerExcluding(['casino']);
    const { base, balance, moves } = await seedCasinoRound(db, '5');
    const grant = await grantFor(base.userId);
    const replies = await Promise.all([
      stake(excludingCasino, base, '4'),
      stake(excludingCasino, base, '4'),
    ]);
    expect(replies.map(({ status }) => status).sort()).toEqual(['applied', 'refused']);
    expect(replies.find(({ status }) => status === 'refused')).toMatchObject({
      reason: 'insufficient_funds',
    });
    expect(await moves()).toHaveLength(1);
    expect(moneyEquals(await balance(), '1')).toBe(true);
    expect(moneyEquals((await grant.row()).bonusBalance, '10')).toBe(true);
  });
  it('reverses an excluded-product stake back to real money once, leaving the bonus untouched', async () => {
    const excludingCasino = ledgerExcluding(['casino']);
    const { base, balance } = await seedCasinoRound(db, '10');
    const grant = await grantFor(base.userId);
    const bet = { ...base, amount: '4', providerRefId: randomUUID() };
    expect(await excludingCasino.api.bet(bet)).toMatchObject({ status: 'applied' });
    expect(moneyEquals(await balance(), '6')).toBe(true);
    const reverse = {
      providerName: base.providerName,
      userId: base.userId,
      gameId: base.gameId,
      currency: base.currency,
      externalRoundId: base.externalRoundId,
      targetRefId: bet.providerRefId,
      providerRefId: randomUUID(),
    };
    expect(await excludingCasino.api.reverse(reverse)).toMatchObject({ status: 'applied' });
    expect(await excludingCasino.api.reverse(reverse)).toMatchObject({ status: 'replayed' });
    expect(moneyEquals(await balance(), '10')).toBe(true);
    expect(moneyEquals((await grant.row()).bonusBalance, '10')).toBe(true);
  });

  it('refuses when the setting covers every grant, including one without a terms exclusion', async () => {
    const excludingCasino = ledgerExcluding(['casino']);
    const { base, balance, moves } = await seedCasinoRound(db, '1');
    const termsExcluded = await grantFor(base.userId, { excludedProducts: ['casino'] });
    const open = await grantFor(base.userId);
    expect(await stake(excludingCasino, base, '5')).toMatchObject({
      status: 'refused',
      reason: 'insufficient_funds',
    });
    expect(await moves()).toEqual([]);
    expect(moneyEquals(await balance(), '1')).toBe(true);
    expect(moneyEquals((await termsExcluded.row()).bonusBalance, '10')).toBe(true);
    expect(moneyEquals((await open.row()).bonusBalance, '10')).toBe(true);
  });
});
