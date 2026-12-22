import { mapConcurrent } from '@openora/core/server';
import { and, lte, isNull, eq } from 'drizzle-orm';
import type {
  AuditWritePort,
  Uuid,
  PlayEligibilityPort,
  WalletCommands,
  ExchangeRateReader,
  IdentityReader,
} from '@openora/core/contracts';
import type { DrizzleService, EventBus, DrizzleTx } from '@openora/core/server';
import {
  promoRace,
  promoRaceWager,
  promoRacePayout,
  promoRaceRoundWager,
} from '../../schema/index.js';
import { announceCashCredit } from '../shared/announce-cash-credit.js';
import { priceForPayout } from '../shared/price-for-payout.js';
import { STUCK_AFTER_FAILURES } from '../shared/stuck-after-failures.js';
import { RACE_STANDING_ORDER } from './race-standing-order.js';
import type { RaceWon } from './race.types.js';

type AuditEntry = Parameters<AuditWritePort['record']>[0];

type PayoutSettled = Pick<
  RaceWon,
  'userId' | 'position' | 'amount' | 'currency' | 'transactionId'
> & { outcome: 'granted' | 'restricted' };

const payoutAudit = (raceId: Uuid, settled: PayoutSettled): AuditEntry => ({
  actorType: 'system',
  action: 'promo.race.payout.settled',
  resourceType: 'promo_race',
  resourceId: raceId,
  before: { settledAt: null },
  after: settled,
});

type Logger = {
  warn: (context: object, message: string) => void;
  error: (context: object, message: string) => void;
};

export type RacePayoutDeps = {
  drizzle: DrizzleService;
  eligibility: PlayEligibilityPort | undefined;
  wallet: WalletCommands | undefined;
  rates: ExchangeRateReader;
  payoutCurrency: string;
  audit: AuditWritePort;
  events: EventBus;
  logger: Logger;
  identity: IdentityReader;
};

async function lockOpenRace(tx: DrizzleTx, raceId: Uuid) {
  const [race] = await tx
    .select({
      id: promoRace.id,
      name: promoRace.name,
      currency: promoRace.currency,
      positions: promoRace.positions,
      closedAt: promoRace.closedAt,
    })
    .from(promoRace)
    .where(eq(promoRace.id, raceId))
    .for('update', { skipLocked: true });
  return race && race.closedAt === null ? race : null;
}

type OpenPayoutRace = NonNullable<Awaited<ReturnType<typeof lockOpenRace>>>;

type PlacedStanding = { userId: Uuid; position: number; prize: string };

async function readUnsettledPlaces(tx: DrizzleTx, race: OpenPayoutRace): Promise<PlacedStanding[]> {
  const paidPositions = race.positions.length;
  const standings =
    paidPositions === 0
      ? []
      : await tx
          .select({ userId: promoRaceWager.userId, wagered: promoRaceWager.wagered })
          .from(promoRaceWager)
          .where(eq(promoRaceWager.raceId, race.id))
          .orderBy(...RACE_STANDING_ORDER)
          .limit(paidPositions);

  const already = await tx
    .select({ userId: promoRacePayout.userId })
    .from(promoRacePayout)
    .where(eq(promoRacePayout.raceId, race.id));
  const settled = new Set(already.map((row) => row.userId));

  return standings.flatMap(({ userId }, index) => {
    const position = race.positions[index];
    return position && !settled.has(userId)
      ? [{ userId, position: index + 1, prize: position.prize }]
      : [];
  });
}

async function recordRestrictedPrize(
  tx: DrizzleTx,
  race: OpenPayoutRace,
  { userId, position, prize }: PlacedStanding,
): Promise<AuditEntry> {
  await tx.insert(promoRacePayout).values({
    raceId: race.id,
    userId,
    position,
    amount: prize,
    currency: race.currency,
    grantId: null,
    outcome: 'restricted',
  });
  return payoutAudit(race.id, {
    userId,
    position,
    amount: prize,
    currency: race.currency,
    outcome: 'restricted',
    transactionId: null,
  });
}

type RacePayoutServiceDeps = RacePayoutDeps & {
  failures: Map<string, number>;
};

async function closeDue(deps: RacePayoutServiceDeps, now: Date): Promise<RaceWon[]> {
  const due = await deps.drizzle.db
    .select({ id: promoRace.id })
    .from(promoRace)
    .where(and(lte(promoRace.endAt, now), isNull(promoRace.closedAt)));

  const won = await mapConcurrent(due, 1, async ({ id }) => {
    try {
      const settled = await deps.drizzle.db.transaction((tx) => settleOne(deps, tx, id, now));
      deps.failures.delete(id);
      return settled;
    } catch (err) {
      const failures = (deps.failures.get(id) ?? 0) + 1;
      deps.failures.set(id, failures);
      deps.logger.error({ err, raceId: id, failures }, 'race settlement failed');
      if (failures >= STUCK_AFTER_FAILURES) {
        deps.logger.error({ raceId: id, failures }, 'race settlement stuck');
      }
      return [];
    }
  });
  return won.flat();
}

async function settleOne(
  deps: RacePayoutServiceDeps,
  tx: DrizzleTx,
  raceId: Uuid,
  settledAt: Date,
): Promise<RaceWon[]> {
  const race = await lockOpenRace(tx, raceId);
  if (!race) {
    return [];
  }
  const places = await readUnsettledPlaces(tx, race);
  const prizes = await mapConcurrent(places, 1, (placed) => settlePlace(deps, tx, race, placed));
  const won = prizes.flatMap(({ win }) => (win ? [win] : []));
  const audits = prizes.map(({ audit }) => audit);

  await tx
    .update(promoRace)
    .set({ closedAt: settledAt, updatedAt: settledAt })
    .where(eq(promoRace.id, raceId));
  await deps.audit.recordManyInTransaction(tx, audits);
  for (const win of won) {
    await deps.events.emitInTransaction(tx, 'promo.race.won', win);
    await announceCashCredit(tx, deps, win);
  }
  await tx.delete(promoRaceRoundWager).where(eq(promoRaceRoundWager.raceId, raceId));
  return won;
}

async function settlePlace(
  deps: RacePayoutServiceDeps,
  tx: DrizzleTx,
  race: OpenPayoutRace,
  placed: PlacedStanding,
): Promise<{ win: RaceWon | null; audit: AuditEntry }> {
  const restricted = (await deps.eligibility?.isRestricted(placed.userId, tx)) ?? true;
  if (restricted) {
    return { win: null, audit: await recordRestrictedPrize(tx, race, placed) };
  }
  const win = await payPrize(deps, tx, race, placed);
  return {
    win,
    audit: payoutAudit(race.id, {
      userId: win.userId,
      position: win.position,
      amount: win.amount,
      currency: win.currency,
      outcome: 'granted',
      transactionId: win.transactionId,
    }),
  };
}

async function payPrize(
  deps: RacePayoutServiceDeps,
  tx: DrizzleTx,
  race: OpenPayoutRace,
  { userId, position, prize }: PlacedStanding,
): Promise<RaceWon> {
  if (!deps.wallet) {
    throw new Error('WALLET_COMMANDS is not bound');
  }
  const priced = await priceForPayout(tx, deps.rates, prize, race.currency, deps.payoutCurrency);
  const sourceRef = `race-payout:${race.id}:${userId}`;
  const credited = await deps.wallet.credit(tx, {
    userId,
    amount: priced.amount,
    currency: priced.currency,
    type: 'cashback',
    allowNewCurrency: true,
    allowNewWallet: true,
    providerRef: { providerName: 'promo-race', providerRefId: sourceRef },
  });
  if (!credited.ok) {
    throw new Error(`race prize credit failed: ${credited.reason}`);
  }
  await tx.insert(promoRacePayout).values({
    raceId: race.id,
    userId,
    position,
    amount: priced.amount,
    currency: priced.currency,
    grantId: null,
    outcome: 'granted',
  });
  return {
    userId,
    raceId: race.id,
    raceName: race.name,
    position,
    amount: priced.amount,
    currency: priced.currency,
    transactionId: credited.moved ? credited.transactionId : null,
  };
}

export function createRacePayoutService(deps: RacePayoutDeps) {
  const resolved: RacePayoutServiceDeps = { ...deps, failures: new Map<Uuid, number>() };
  return {
    closeDue: (now: Date) => closeDue(resolved, now),
  };
}

export type RacePayoutService = ReturnType<typeof createRacePayoutService>;
