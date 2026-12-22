import { randomUUID } from 'node:crypto';
import { bonusGrantPort } from '../wiring/grant.js';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditOutbox, findOneOrThrow, moneyEquals } from '@openora/core/server';
import { createCasinoLedger, seedCasinoRound } from '../../../testing/casino-ledger-harness.js';
import { createTestDb, type TestDb } from '../../../testing/real-infra.js';
import { promoGrant, promoGrantEntry, promoWeight, promoWeightProfile } from '../schema/index.js';
import { GrantNotForfeitableError } from '../service/grant/grant.errors.js';
import { forfeitGrant } from '../service/grant/forfeit-grant.js';
import { activateGrant } from '../service/grant/activate-grant.js';
import { expireDueGrants, forfeitAllGrantsFor } from '../service/grant/forfeit-held-grants.js';
import { BonusSlotTakenError } from '../service/shared/shared.errors.js';

let db: TestDb;
let harness: ReturnType<typeof createCasinoLedger>;

beforeAll(async () => {
  db = await createTestDb();
  harness = createCasinoLedger(db);
});

afterAll(async () => db?.drop());

async function grantFor(
  userId: string,
  excludedProducts: ['casino'] | [] = [],
  grants = harness.grants,
) {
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
    grants.grant(tx, {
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
    const lifecycle = {
      drizzle: db.drizzle,
      audit: harness.audit,
      events: harness.events,
      playEligibility: {
        isRestricted: async () => true,
      },
      concurrency: 'multiple' as const,
    };
    await expect(
      forfeitGrant(lifecycle, {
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

  it('holds a second deposit grant pending while one is active and activates it once the first is forfeited', async () => {
    const { base } = await seedCasinoRound(db, '1');
    const slotGrants = bonusGrantPort({ audit: harness.audit, concurrency: 'single' as const });
    const lifecycle = {
      drizzle: db.drizzle,
      audit: harness.audit,
      events: harness.events,
      playEligibility: { isRestricted: async () => false },
      concurrency: 'single' as const,
    };
    const first = await grantFor(base.userId, [], slotGrants);
    const second = await grantFor(base.userId, [], slotGrants);
    expect((await second.row()).status).toBe('pending');

    await expect(
      activateGrant(lifecycle, { userId: base.userId, grantId: second.grantId }),
    ).rejects.toBeInstanceOf(BonusSlotTakenError);
    expect((await second.row()).status).toBe('pending');

    await forfeitGrant(lifecycle, {
      grantId: first.grantId,
      reason: 'admin',
      note: 'Staff forfeit',
    });
    await activateGrant(lifecycle, { userId: base.userId, grantId: second.grantId });
    expect((await second.row()).status).toBe('active');
  });

  it('expires a grant past its expiry once and leaves the real balance alone', async () => {
    const { base, balance } = await seedCasinoRound(db, '100');
    const grant = await grantFor(base.userId);
    await db.drizzle.db
      .update(promoGrant)
      .set({ expiresAt: sql`now() - interval '1 minute'` })
      .where(eq(promoGrant.id, grant.grantId));
    const lifecycle = {
      drizzle: db.drizzle,
      audit: harness.audit,
      events: harness.events,
      playEligibility: {
        isRestricted: async () => false,
      },
      concurrency: 'multiple' as const,
    };

    const closed = await expireDueGrants(lifecycle);
    expect(closed.map(({ grantId }) => grantId)).toContain(grant.grantId);
    const expired = await grant.row();
    expect(expired.status).toBe('expired');
    expect(moneyEquals(expired.bonusBalance, '0')).toBe(true);
    const afterExpiry = await balance();
    expect(afterExpiry).toBeDefined();
    expect(afterExpiry !== undefined && moneyEquals(afterExpiry, '100')).toBe(true);

    expect((await expireDueGrants(lifecycle)).map(({ grantId }) => grantId)).not.toContain(
      grant.grantId,
    );
    const afterSecondSweep = await balance();
    expect(afterSecondSweep).toBeDefined();
    expect(afterSecondSweep !== undefined && moneyEquals(afterSecondSweep, '100')).toBe(true);
  });

  it('forfeits winnings credited to the bonus balance when the grant expires and records the grant and expiry audit rows', async () => {
    const { base, balance } = await seedCasinoRound(db, '0');
    const grant = await grantFor(base.userId);
    expect(
      await harness.api.bet({ ...base, amount: '5', providerRefId: randomUUID() }),
    ).toMatchObject({ status: 'applied' });
    expect(
      await harness.api.win({ ...base, amount: '15', providerRefId: randomUUID(), isFinal: true }),
    ).toMatchObject({ status: 'applied' });
    expect(moneyEquals((await grant.row()).bonusBalance, '20')).toBe(true);
    const realBeforeExpiry = await balance();
    expect(realBeforeExpiry).toBeDefined();
    expect(realBeforeExpiry !== undefined && moneyEquals(realBeforeExpiry, '0')).toBe(true);

    await db.drizzle.db
      .update(promoGrant)
      .set({ expiresAt: sql`now() - interval '1 minute'` })
      .where(eq(promoGrant.id, grant.grantId));
    const lifecycle = {
      drizzle: db.drizzle,
      audit: harness.audit,
      events: harness.events,
      playEligibility: {
        isRestricted: async () => false,
      },
      concurrency: 'multiple' as const,
    };
    await expireDueGrants(lifecycle);

    const expired = await grant.row();
    expect(expired.status).toBe('expired');
    expect(moneyEquals(expired.bonusBalance, '0')).toBe(true);
    const realAfterExpiry = await balance();
    expect(realAfterExpiry).toBeDefined();
    expect(realAfterExpiry !== undefined && moneyEquals(realAfterExpiry, '0')).toBe(true);
    const actions = (
      await db.drizzle.db
        .select({ action: sql<string>`${auditOutbox.entry}->>'action'` })
        .from(auditOutbox)
        .where(sql`${auditOutbox.entry}->>'resourceId' = ${grant.grantId}`)
    ).map(({ action }) => action);
    expect(actions).toEqual(expect.arrayContaining(['promo.bonus.granted', 'promo.bonus.expired']));
  });

  it('forfeits an excluded player’s grants once even when the job is redelivered', async () => {
    const { base, balance } = await seedCasinoRound(db, '100');
    const grant = await grantFor(base.userId);
    const lifecycle = {
      drizzle: db.drizzle,
      audit: harness.audit,
      events: harness.events,
      playEligibility: {
        isRestricted: async () => true,
      },
      concurrency: 'multiple' as const,
    };
    const replies = await Promise.all([
      forfeitAllGrantsFor(lifecycle, base.userId, 'self_exclusion'),
      forfeitAllGrantsFor(lifecycle, base.userId, 'self_exclusion'),
    ]);
    expect(replies.flat()).toHaveLength(1);
    expect((await grant.row()).status).toBe('forfeited');
    expect(moneyEquals((await grant.row()).bonusBalance, '0')).toBe(true);
    expect((await grant.entries()).map(({ type }) => type).sort()).toEqual(['forfeit', 'grant']);
    expect(moneyEquals((await balance()) ?? '0', '100')).toBe(true);
  });
});
