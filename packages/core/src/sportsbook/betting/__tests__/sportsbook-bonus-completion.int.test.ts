import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { eventOutbox, findOneOrThrow } from '@openora/core/server';
import {
  promoGrant,
  promoGrantEntry,
  promoWeight,
  promoWeightProfile,
} from '@openora/core/promo/schema/bonus';
import {
  PROVIDER,
  applied,
  bootLedger,
  reserveArgs,
  seedBettor,
  txId,
  type LedgerHarness,
} from '../../../testing/sportsbook-ledger-harness.js';

let h: LedgerHarness;

beforeAll(async () => {
  h = await bootLedger();
}, 120_000);

afterAll(() => h?.testDb.drop());

const db = () => h.testDb.drizzle.db;

async function grantTo(userId: string) {
  const profile = findOneOrThrow(
    await db().insert(promoWeightProfile).values({ name: randomUUID() }).returning(),
    new Error('Missing seeded weight profile'),
  );
  await db().insert(promoWeight).values({
    profileId: profile.id,
    scope: 'product',
    scopeRef: 'casino',
    contributionPercent: '100',
  });
  const outcome = await db().transaction((tx) =>
    h.grants.grant(tx, {
      userId,
      currency: 'USD',
      amount: '10',
      source: 'deposit',
      sourceRef: randomUUID(),
      actor: { type: 'system' },
      buckets: { linked: '0', unlinked: '100' },
      terms: {
        wageringMultiplier: '2',
        expiryDays: 30,
        weightProfileId: profile.id,
        excludedProducts: [],
      },
    }),
  );
  if (!outcome.ok) {
    throw new Error(`Grant refused: ${outcome.reason}`);
  }
  return outcome.grantId;
}

async function wagerTheRequirementInCasino(userId: string) {
  const round = { providerName: 'casino', externalRoundId: randomUUID() };
  await db().transaction(async (tx) => {
    const debit = await h.walletCommands.debit(tx, {
      userId,
      amount: '20',
      type: 'bet',
      currency: 'USD',
      providerRef: { ...round, providerRefId: randomUUID() },
      context: { provider: 'casino', product: 'casino' },
    });
    if (!debit.ok) {
      throw new Error('Casino debit refused');
    }
    await h.walletCommands.closeRound(tx, { userId, currency: 'USD', providerRef: round });
  });
}

async function grantState(grantId: string) {
  const [grants, converted, events] = await Promise.all([
    db().select().from(promoGrant).where(eq(promoGrant.id, grantId)),
    db()
      .select()
      .from(promoGrantEntry)
      .where(and(eq(promoGrantEntry.grantId, grantId), eq(promoGrantEntry.type, 'convert'))),
    db()
      .select()
      .from(eventOutbox)
      .where(
        and(
          eq(eventOutbox.topic, 'promo.bonus.completed'),
          sql`${eventOutbox.payload}->>'grantId' = ${grantId}`,
        ),
      ),
  ]);
  return { status: grants[0]?.status, converted: converted.length, events: events.length };
}

async function heldGrant() {
  const { userId, sessionId } = await seedBettor(h.testDb, '100');
  const grantId = await grantTo(userId);
  const bet = reserveArgs(sessionId, { stake: '5' });
  applied(await h.ledger.reserve(bet));
  await wagerTheRequirementInCasino(userId);
  expect(await grantState(grantId)).toEqual({ status: 'active', converted: 0, events: 0 });
  return {
    grantId,
    request: () => ({
      provider: PROVIDER,
      providerTxId: txId(),
      providerBetId: bet.providerBetId,
    }),
  };
}

const completedOnce = { status: 'completed', converted: 1, events: 1 };

it('a cancel that closes the last open bet announces the completed bonus once', async () => {
  const { grantId, request } = await heldGrant();
  const cancel = { ...request(), reason: 'rejected' as const };
  applied(await h.ledger.cancel(cancel));
  applied(await h.ledger.cancel(cancel));
  expect(await grantState(grantId)).toEqual(completedOnce);
});

it.each([
  ['void', '5'],
  ['won', '12'],
  ['lost', '0'],
] as const)(
  'a %s settlement that closes the last open bet announces the completed bonus once',
  async (result, payout) => {
    const { grantId, request } = await heldGrant();
    applied(await h.ledger.confirm(request()));
    const settle = { ...request(), result, payout };
    applied(await h.ledger.settle(settle));
    applied(await h.ledger.settle(settle));
    expect(await grantState(grantId)).toEqual(completedOnce);
  },
);
