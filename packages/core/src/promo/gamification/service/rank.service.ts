import { and, asc, count, eq, inArray, or, sql } from 'drizzle-orm';
import type {
  AuditWritePort,
  ExchangeRateReader,
  RankPeriodicBasis,
  RankProgressBasis,
  SettledWagerArgs,
  WagerReversalArgs,
  WagerTrackingArgs,
  WagerTrackingCommands,
  WagerTrackingWalletCredit,
  WagerWinArgs,
} from '@openora/core/contracts';
import {
  houseEdge,
  makeNotFoundError,
  moneyAdd,
  moneyCompare,
  moneyMultiplyDivide,
  moneySubtract,
  withAdvisoryXactLocks,
  type DrizzleService,
  type DrizzleTx,
} from '@openora/core/server';
import type {
  PlayerRank,
  RankLadder,
  RankLookupEntry,
  RankPlayersEntry,
} from '../contract/index.js';
import {
  openPeriodKey,
  periodLockKey,
  RANK_PERIOD_KINDS,
  type RankPeriodKind,
} from '../shared/rank-period.js';
import { TIER_COLUMNS, readPeriodicPayout, toLadder } from '../shared/rank-ladder.js';
import {
  promoPlayerRank,
  promoRankConfig,
  promoRankLevelUp,
  promoRankPeriodPayout,
  promoRankPeriodWager,
  promoRankRoundWager,
  promoRankTier,
  type PromoPlayerRank,
  type PromoRankConfig,
  type PromoRankTier,
} from '../schema/index.js';

export const RankLadderNotConfiguredError = makeNotFoundError('RankLadder');

type LadderRung = Pick<PromoRankTier, 'id' | 'position' | 'wagerThreshold'>;

const tierFor = <T extends LadderRung>(ladder: readonly T[], lifetime: string) =>
  ladder.filter((tier) => moneyCompare(tier.wagerThreshold, lifetime) <= 0).at(-1);

const countsToward = (eligibleProducts: readonly string[], product: string) =>
  eligibleProducts.length === 0 || eligibleProducts.includes(product);

const SETTLED_PRODUCT = 'sportsbook';

const isPositive = (amount: string) => moneyCompare(amount, '0') > 0;

type NetLossPeriod = { kind: RankPeriodKind; periodKey: string };

export class RankService implements WagerTrackingCommands {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly rates: ExchangeRateReader,
    private readonly audit: AuditWritePort,
    private readonly logger: { warn: (context: object, message: string) => void },
    private readonly periodicBasis: RankPeriodicBasis = 'flat',
    private readonly progressBasis: RankProgressBasis = 'total',
  ) {}

  async recordWager(tx: DrizzleTx, args: WagerTrackingArgs): Promise<WagerTrackingWalletCredit[]> {
    if (moneyCompare(args.amount, '0') <= 0) {
      return [];
    }
    const [config] = await tx
      .select({
        eligibleProducts: promoRankConfig.eligibleProducts,
        payoutAnchors: promoRankConfig.payoutAnchors,
      })
      .from(promoRankConfig);
    if (!config) {
      return [];
    }
    const ladder = await tx
      .select({
        id: promoRankTier.id,
        position: promoRankTier.position,
        wagerThreshold: promoRankTier.wagerThreshold,
        levelUpBonus: promoRankTier.levelUpBonus,
        currency: promoRankTier.currency,
      })
      .from(promoRankTier)
      .orderBy(asc(promoRankTier.position));
    const [lowest] = ladder;
    if (!lowest) {
      return [];
    }
    const eligible = countsToward(config.eligibleProducts, args.context.product);
    const amount = !eligible
      ? '0'
      : args.currency === lowest.currency
        ? args.amount
        : await this.rates.convert(args.amount, args.currency, lowest.currency, tx);
    if (amount === null) {
      this.logger.warn(
        {
          userId: args.userId,
          from: args.currency,
          to: lowest.currency,
          amount: args.amount,
        },
        'rank wager skipped - no exchange rate',
      );
      return [];
    }

    const wagered =
      this.progressBasis === 'total'
        ? amount
        : moneyMultiplyDivide(amount, args.realAmount, args.amount);

    const nativeMargin = eligible ? houseEdge(args.realAmount, args.context.rtp) : '0';
    const margin =
      args.currency === lowest.currency
        ? nativeMargin
        : moneyMultiplyDivide(amount, nativeMargin, args.amount);
    const tracksNetLoss = eligible && this.periodicBasis === 'margin';
    const ladderStake = !tracksNetLoss
      ? '0'
      : args.currency === lowest.currency
        ? args.realAmount
        : moneyMultiplyDivide(amount, args.realAmount, args.amount);
    const countedAtStake = tracksNetLoss && args.context.product !== SETTLED_PRODUCT;
    const now = new Date();
    let netLossPeriods: NetLossPeriod[] = [];

    if (args.round && isPositive(args.realAmount)) {
      const [round] = await tx
        .insert(promoRankRoundWager)
        .values({
          userId: args.userId,
          ...args.round,
          currency: args.currency,
          ladderCurrency: lowest.currency,
          stake: args.realAmount,
          margin,
          ladderStake,
          netLossCounted: countedAtStake,
        })
        .onConflictDoUpdate({
          target: [
            promoRankRoundWager.userId,
            promoRankRoundWager.providerName,
            promoRankRoundWager.currency,
            promoRankRoundWager.externalRoundId,
            promoRankRoundWager.ladderCurrency,
          ],
          set: {
            stake: sql`${promoRankRoundWager.stake} + ${args.realAmount}::numeric`,
            margin: sql`${promoRankRoundWager.margin} + ${margin}::numeric`,
            ladderStake: sql`${promoRankRoundWager.ladderStake} + ${ladderStake}::numeric`,
            netLossCounted: sql`${promoRankRoundWager.netLossCounted} OR ${countedAtStake}`,
          },
        })
        .returning({ createdAt: promoRankRoundWager.createdAt });
      if (round && countedAtStake && isPositive(ladderStake)) {
        netLossPeriods = await this.netLossPeriods(tx, round.createdAt, config.payoutAnchors, now);
      }
    }
    if (!eligible) {
      return [];
    }
    const openKeys = new Map(
      RANK_PERIOD_KINDS.map((kind) => [kind, openPeriodKey(kind, now, config.payoutAnchors)]),
    );
    const bookedOpen = (kind: RankPeriodKind) =>
      netLossPeriods.some(
        (period) => period.kind === kind && period.periodKey === openKeys.get(kind),
      );

    await tx
      .insert(promoRankPeriodWager)
      .values(
        RANK_PERIOD_KINDS.map((kind) => ({
          userId: args.userId,
          kind,
          periodKey: openKeys.get(kind) ?? openPeriodKey(kind, now, config.payoutAnchors),
          currency: lowest.currency,
          wagered,
          margin,
          netLoss: bookedOpen(kind) ? ladderStake : '0',
          staked: true,
        })),
      )
      .onConflictDoUpdate({
        target: [
          promoRankPeriodWager.userId,
          promoRankPeriodWager.kind,
          promoRankPeriodWager.periodKey,
        ],
        set: {
          wagered: sql`${promoRankPeriodWager.wagered} + ${wagered}::numeric`,
          margin: sql`${promoRankPeriodWager.margin} + ${margin}::numeric`,
          netLoss: sql`${promoRankPeriodWager.netLoss} + excluded.net_loss`,
          staked: true,
          updatedAt: sql`now()`,
        },
      });
    await this.shiftNetLoss(tx, {
      userId: args.userId,
      currency: lowest.currency,
      delta: ladderStake,
      periods: netLossPeriods.filter(({ kind }) => !bookedOpen(kind)),
      staked: true,
    });

    const [rank] = await tx
      .insert(promoPlayerRank)
      .values({
        userId: args.userId,
        currency: lowest.currency,
        lifetimeWagered: wagered,
        lastWageredAt: sql`now()`,
      })
      .onConflictDoUpdate({
        target: promoPlayerRank.userId,
        set: {
          lifetimeWagered: sql`${promoPlayerRank.lifetimeWagered} + ${wagered}::numeric`,
          lastWageredAt: sql`now()`,
          updatedAt: sql`now()`,
        },
      })
      .returning({
        lifetimeWagered: promoPlayerRank.lifetimeWagered,
        tierId: promoPlayerRank.tierId,
      });
    const reached = rank && tierFor(ladder, rank.lifetimeWagered);
    const current = ladder.find((tier) => tier.id === rank?.tierId);
    if (!reached || (current && reached.position <= current.position)) {
      return [];
    }
    await tx
      .update(promoPlayerRank)
      .set({ tierId: reached.id })
      .where(eq(promoPlayerRank.userId, args.userId));

    const earned = ladder.flatMap((tier) =>
      tier.position > (current?.position ?? -1) &&
      tier.position <= reached.position &&
      tier.levelUpBonus !== null
        ? [
            {
              userId: args.userId,
              tierId: tier.id,
              currency: lowest.currency,
              amount: tier.levelUpBonus,
            },
          ]
        : [],
    );
    if (earned.length > 0) {
      await tx.insert(promoRankLevelUp).values(earned).onConflictDoNothing();
    }

    await this.audit.recordInTransaction(tx, {
      actorType: 'system',
      action: 'promo.rank.changed',
      resourceType: 'promo_player_rank',
      resourceId: args.userId,
      before: { tierId: current?.id ?? null },
      after: { tierId: reached.id },
    });
    return [];
  }

  async reverseWager(tx: DrizzleTx, args: WagerReversalArgs): Promise<void> {
    if (!isPositive(args.realAmount)) {
      return;
    }
    const anchors = await this.payoutAnchors(tx);
    if (!anchors) {
      return;
    }
    const rounds = await this.lockRounds(tx, args);
    const now = new Date();
    let remaining = args.realAmount;
    for (const round of rounds) {
      if (!isPositive(round.stake) || !isPositive(remaining)) {
        continue;
      }
      const stake = moneyCompare(remaining, round.stake) >= 0 ? round.stake : remaining;
      const margin = moneyMultiplyDivide(round.margin, stake, round.stake);
      const ladderStake = moneyMultiplyDivide(round.ladderStake, stake, round.stake);
      remaining = moneySubtract(remaining, stake);
      if (moneyCompare(stake, round.stake) === 0) {
        await tx.delete(promoRankRoundWager).where(eq(promoRankRoundWager.id, round.id));
      } else {
        await tx
          .update(promoRankRoundWager)
          .set({
            stake: sql`${promoRankRoundWager.stake} - ${stake}::numeric`,
            margin: sql`${promoRankRoundWager.margin} - ${margin}::numeric`,
            ladderStake: sql`${promoRankRoundWager.ladderStake} - ${ladderStake}::numeric`,
          })
          .where(eq(promoRankRoundWager.id, round.id));
      }
      if (round.netLossCounted && isPositive(ladderStake)) {
        await this.shiftNetLoss(tx, {
          userId: args.userId,
          currency: round.ladderCurrency,
          delta: moneySubtract('0', ladderStake),
          periods: await this.netLossPeriods(tx, round.createdAt, anchors, now),
        });
      }
      if (!isPositive(margin)) {
        continue;
      }
      for (const kind of RANK_PERIOD_KINDS) {
        await tx
          .update(promoRankPeriodWager)
          .set({
            margin: sql`GREATEST(0, ${promoRankPeriodWager.margin} - ${margin}::numeric)`,
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(promoRankPeriodWager.userId, args.userId),
              eq(promoRankPeriodWager.kind, kind),
              eq(promoRankPeriodWager.periodKey, openPeriodKey(kind, now, anchors)),
              eq(promoRankPeriodWager.currency, round.ladderCurrency),
            ),
          );
      }
    }
  }

  async recordWin(tx: DrizzleTx, args: WagerWinArgs): Promise<void> {
    if (this.periodicBasis !== 'margin' || !isPositive(args.realAmount)) {
      return;
    }
    const anchors = await this.payoutAnchors(tx);
    if (!anchors) {
      return;
    }
    const rounds = await this.lockRounds(tx, args);
    const staked = rounds.reduce((sum, round) => moneyAdd(sum, round.stake), '0');
    if (!isPositive(staked)) {
      return;
    }
    const now = new Date();
    for (const round of rounds) {
      const win = moneyMultiplyDivide(round.ladderStake, args.realAmount, staked);
      if (!isPositive(win)) {
        continue;
      }
      await tx
        .update(promoRankRoundWager)
        .set({ ladderWin: sql`${promoRankRoundWager.ladderWin} + ${win}::numeric` })
        .where(eq(promoRankRoundWager.id, round.id));
      if (round.netLossCounted) {
        await this.shiftNetLoss(tx, {
          userId: args.userId,
          currency: round.ladderCurrency,
          delta: moneySubtract('0', win),
          periods: await this.netLossPeriods(tx, round.createdAt, anchors, now),
        });
      }
    }
  }

  async recordSettledWager(
    tx: DrizzleTx,
    args: SettledWagerArgs,
  ): Promise<WagerTrackingWalletCredit[]> {
    if (this.periodicBasis !== 'margin') {
      return [];
    }
    const anchors = await this.payoutAnchors(tx);
    if (!anchors) {
      return [];
    }
    const now = new Date();
    for (const round of await this.lockRounds(tx, args)) {
      if (round.netLossCounted || !isPositive(round.ladderStake)) {
        continue;
      }
      await tx
        .update(promoRankRoundWager)
        .set({ netLossCounted: true })
        .where(eq(promoRankRoundWager.id, round.id));
      await this.shiftNetLoss(tx, {
        userId: args.userId,
        currency: round.ladderCurrency,
        delta: moneySubtract(round.ladderStake, round.ladderWin),
        periods: await this.netLossPeriods(tx, round.createdAt, anchors, now),
      });
    }
    return [];
  }

  async reopenSettledWager(tx: DrizzleTx, args: WagerReversalArgs): Promise<void> {
    if (this.periodicBasis !== 'margin') {
      return;
    }
    const anchors = await this.payoutAnchors(tx);
    if (!anchors) {
      return;
    }
    const now = new Date();
    for (const round of await this.lockRounds(tx, args)) {
      if (!round.netLossCounted) {
        continue;
      }
      await tx
        .update(promoRankRoundWager)
        .set({ netLossCounted: false, ladderWin: '0' })
        .where(eq(promoRankRoundWager.id, round.id));
      await this.shiftNetLoss(tx, {
        userId: args.userId,
        currency: round.ladderCurrency,
        delta: moneySubtract(round.ladderWin, round.ladderStake),
        periods: await this.netLossPeriods(tx, round.createdAt, anchors, now),
      });
    }
  }

  private async payoutAnchors(tx: DrizzleTx): Promise<PromoRankConfig['payoutAnchors'] | null> {
    const [config] = await tx
      .select({ payoutAnchors: promoRankConfig.payoutAnchors })
      .from(promoRankConfig);
    return config?.payoutAnchors ?? null;
  }

  private lockRounds(tx: DrizzleTx, key: Pick<WagerReversalArgs, 'userId' | 'currency' | 'round'>) {
    return tx
      .select()
      .from(promoRankRoundWager)
      .where(
        and(
          eq(promoRankRoundWager.userId, key.userId),
          eq(promoRankRoundWager.providerName, key.round.providerName),
          eq(promoRankRoundWager.currency, key.currency),
          eq(promoRankRoundWager.externalRoundId, key.round.externalRoundId),
        ),
      )
      .orderBy(asc(promoRankRoundWager.ladderCurrency))
      .for('update');
  }

  private async netLossPeriods(
    tx: DrizzleTx,
    opened: Date,
    anchors: PromoRankConfig['payoutAnchors'],
    now: Date,
  ): Promise<NetLossPeriod[]> {
    const periods = RANK_PERIOD_KINDS.map((kind) => ({
      kind,
      periodKey: openPeriodKey(kind, opened, anchors),
      open: openPeriodKey(kind, now, anchors),
    }));
    const closed = periods.filter(({ periodKey, open }) => periodKey !== open);
    const pinned =
      closed.length === 0
        ? []
        : await withAdvisoryXactLocks(
            tx,
            closed.map(({ kind, periodKey }) => periodLockKey(kind, periodKey)),
            () =>
              tx
                .select({
                  kind: promoRankPeriodPayout.kind,
                  periodKey: promoRankPeriodPayout.periodKey,
                })
                .from(promoRankPeriodPayout)
                .where(
                  or(
                    ...closed.map(({ kind, periodKey }) =>
                      and(
                        eq(promoRankPeriodPayout.kind, kind),
                        eq(promoRankPeriodPayout.periodKey, periodKey),
                      ),
                    ),
                  ),
                ),
            'shared',
          );
    return periods.map(({ kind, periodKey, open }) => ({
      kind,
      periodKey: pinned.some((paid) => paid.kind === kind && paid.periodKey === periodKey)
        ? open
        : periodKey,
    }));
  }

  private async shiftNetLoss(
    tx: DrizzleTx,
    shift: {
      userId: PromoPlayerRank['userId'];
      currency: string;
      delta: string;
      periods: readonly NetLossPeriod[];
      staked?: boolean;
    },
  ): Promise<void> {
    if (moneyCompare(shift.delta, '0') === 0 || shift.periods.length === 0) {
      return;
    }
    await tx
      .insert(promoRankPeriodWager)
      .values(
        shift.periods.map(({ kind, periodKey }) => ({
          userId: shift.userId,
          kind,
          periodKey,
          currency: shift.currency,
          netLoss: shift.delta,
          staked: shift.staked === true,
        })),
      )
      .onConflictDoUpdate({
        target: [
          promoRankPeriodWager.userId,
          promoRankPeriodWager.kind,
          promoRankPeriodWager.periodKey,
        ],
        set: {
          netLoss: sql`${promoRankPeriodWager.netLoss} + ${shift.delta}::numeric`,
          staked: sql`${promoRankPeriodWager.staked} OR excluded.staked`,
          updatedAt: sql`now()`,
        },
      });
  }

  async getLadder(): Promise<RankLadder> {
    const tiers = await this.drizzle.db
      .select({ ...TIER_COLUMNS, currency: promoRankTier.currency })
      .from(promoRankTier)
      .orderBy(asc(promoRankTier.position));
    const [lowest] = tiers;
    if (!lowest) {
      throw new RankLadderNotConfiguredError('default');
    }
    return toLadder(
      lowest.currency,
      tiers,
      this.periodicBasis,
      await readPeriodicPayout(this.drizzle.db),
    );
  }

  async lookup(userIds: readonly PromoPlayerRank['userId'][]): Promise<RankLookupEntry[]> {
    if (userIds.length === 0) {
      return [];
    }
    const rows = await this.drizzle.db
      .select({
        userId: promoPlayerRank.userId,
        tierKey: promoRankTier.key,
        tierName: promoRankTier.name,
      })
      .from(promoPlayerRank)
      .leftJoin(promoRankTier, eq(promoRankTier.id, promoPlayerRank.tierId))
      .where(inArray(promoPlayerRank.userId, userIds));
    const byUser = new Map(rows.map((row) => [row.userId, row]));
    return userIds.map((userId) => {
      const row = byUser.get(userId);
      return { userId, tierKey: row?.tierKey ?? null, tierName: row?.tierName ?? null };
    });
  }

  playersPerTier(): Promise<RankPlayersEntry[]> {
    return this.drizzle.db
      .select({ tierId: promoRankTier.id, players: count(promoPlayerRank.id) })
      .from(promoRankTier)
      .leftJoin(promoPlayerRank, eq(promoPlayerRank.tierId, promoRankTier.id))
      .groupBy(promoRankTier.id)
      .orderBy(asc(promoRankTier.position));
  }

  async getForPlayer(userId: PromoPlayerRank['userId']): Promise<PlayerRank> {
    const ladder = await this.getLadder();
    const [row] = await this.drizzle.db
      .select({ lifetimeWagered: promoPlayerRank.lifetimeWagered, tierId: promoPlayerRank.tierId })
      .from(promoPlayerRank)
      .where(eq(promoPlayerRank.userId, userId));
    const lifetimeWagered = row?.lifetimeWagered ?? '0';
    return {
      currency: ladder.currency,
      periodicBasis: ladder.periodicBasis,
      periodicPayout: ladder.periodicPayout,
      lifetimeWagered,
      tierId: row?.tierId ?? tierFor(ladder.tiers, lifetimeWagered)?.id ?? null,
      tiers: ladder.tiers,
    };
  }
}
