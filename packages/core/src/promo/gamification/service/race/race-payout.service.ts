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

export class RacePayoutService {
  private readonly failures = new Map<Uuid, number>();

  constructor(private readonly deps: RacePayoutDeps) {}

  async closeDue(now: Date): Promise<RaceWon[]> {
    const due = await this.deps.drizzle.db
      .select({ id: promoRace.id })
      .from(promoRace)
      .where(and(lte(promoRace.endAt, now), isNull(promoRace.closedAt)));

    const won: RaceWon[] = [];
    for (const { id } of due) {
      try {
        won.push(...(await this.deps.drizzle.db.transaction((tx) => this.settleOne(tx, id, now))));
        this.failures.delete(id);
      } catch (err) {
        const failures = (this.failures.get(id) ?? 0) + 1;
        this.failures.set(id, failures);
        this.deps.logger.error({ err, raceId: id, failures }, 'race settlement failed');
        if (failures >= STUCK_AFTER_FAILURES) {
          this.deps.logger.error({ raceId: id, failures }, 'race settlement stuck');
        }
      }
    }
    return won;
  }

  private async settleOne(tx: DrizzleTx, raceId: Uuid, settledAt: Date): Promise<RaceWon[]> {
    const race = await lockOpenRace(tx, raceId);
    if (!race) {
      return [];
    }
    const won: RaceWon[] = [];
    const audits: AuditEntry[] = [];
    for (const placed of await readUnsettledPlaces(tx, race)) {
      const restricted = (await this.deps.eligibility?.isRestricted(placed.userId, tx)) ?? true;
      if (restricted) {
        audits.push(await recordRestrictedPrize(tx, race, placed));
        continue;
      }
      const win = await this.payPrize(tx, race, placed);
      audits.push(
        payoutAudit(raceId, {
          userId: win.userId,
          position: win.position,
          amount: win.amount,
          currency: win.currency,
          outcome: 'granted',
          transactionId: win.transactionId,
        }),
      );
      won.push(win);
    }

    await tx
      .update(promoRace)
      .set({ closedAt: settledAt, updatedAt: settledAt })
      .where(eq(promoRace.id, raceId));
    await this.deps.audit.recordManyInTransaction(tx, audits);
    for (const win of won) {
      await this.deps.events.emitInTransaction(tx, 'promo.race.won', win);
      await announceCashCredit(tx, this.deps, win);
    }
    await tx.delete(promoRaceRoundWager).where(eq(promoRaceRoundWager.raceId, raceId));
    return won;
  }

  private async payPrize(
    tx: DrizzleTx,
    race: OpenPayoutRace,
    { userId, position, prize }: PlacedStanding,
  ): Promise<RaceWon> {
    if (!this.deps.wallet) {
      throw new Error('WALLET_COMMANDS is not bound');
    }
    const priced = await priceForPayout(
      tx,
      this.deps.rates,
      prize,
      race.currency,
      this.deps.payoutCurrency,
    );
    const sourceRef = `race-payout:${race.id}:${userId}`;
    const credited = await this.deps.wallet.credit(tx, {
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
}
