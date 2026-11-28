import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

async function grantFor(userId: string, excludedProducts: ['casino'] | [] = []) {
  const { db: pg } = db.drizzle;
  const profile = findOneOrThrow(
    await pg.insert(promoWeightProfile).values({ name: randomUUID() }).returning(),
    new Error('Missing seeded weight profile'),
  );
  await pg.insert(promoWeight).values({
    profileId: profile.id,
    scope: 'product',
    scopeRef: 'casino',
    contributionPercent: '100',
  });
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
        excludedProducts,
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
    expect(moneyEquals((await balance()) ?? '0', '60')).toBe(true);
    expect(moneyEquals((await grant.row()).bonusBalance, '10')).toBe(true);
    await Promise.all(rounds.map((round) => harness.api.closeRound(round)));
    expect((await grant.row()).status).toBe('completed');
    expect((await grant.entries()).filter(({ type }) => type === 'convert')).toHaveLength(1);
    expect(moneyEquals((await balance()) ?? '0', '70')).toBe(true);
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
    expect(moneyEquals((await balance()) ?? '0', '70')).toBe(true);
  });

  it('does not draw from an active bonus to pay for an excluded product', async () => {
    const { base, balance, moves } = await seedCasinoRound(db, '1');
    const grant = await grantFor(base.userId, ['casino']);
    expect(
      await harness.api.bet({
        ...base,
        amount: '2',
        providerRefId: randomUUID(),
      }),
    ).toMatchObject({ status: 'refused', reason: 'insufficient_funds' });
    expect(await moves()).toEqual([]);
    expect(moneyEquals((await balance()) ?? '0', '1')).toBe(true);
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
    expect(moneyEquals((await balance()) ?? '0', '100')).toBe(true);
  });
});
