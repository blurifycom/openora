import { DAY_MS } from '@openora/core/contracts';
import { and, asc, eq, gt, gte, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type {
  BonusGrantCommands,
  ExchangeRateReader,
  DomainEventPayload,
  LedgerPlayEligibilityPort,
  RankPeriodicBasis,
  Uuid,
  WalletReader,
} from '@openora/core/contracts';
import {
  moneyAdd,
  moneyCompare,
  moneyMin,
  moneyDivide,
  moneyScaleBy,
  withAdvisoryXactLocks,
  type DrizzleService,
  type DrizzleTx,
  type EventBus,
} from '@openora/core/server';
import {
  promoPlayerRank,
  promoRankConfig,
  promoRankLevelUp,
  promoRankPeriodPayout,
  promoRankPeriodWager,
  promoRankPeriodicReward,
  promoRankRoundWager,
  promoRankTier,
  type RankRewardTerms,
  type RankRewards,
} from '../schema/index.js';
import type { RankPeriodicRewardTerms } from '../contract/index.js';
import {
  lastCompletePeriod,
  periodLockKey,
  RANK_PERIOD_KINDS,
  type RankPeriod,
  type RankPeriodKind,
} from '../shared/rank-period.js';
import { cashClaimBlocker } from '../shared/cash-claim-eligibility.js';

type Granted = DomainEventPayload<'promo.bonus.granted'>;
type Claimable = DomainEventPayload<'promo.rank.reward.claimable'>;
type RankChanged = DomainEventPayload<'promo.rank.changed'>;

type PayoutSettings = { currency: string | null; inPlayerCurrency: boolean };

type Logger = {
  info: (context: object, message: string) => void;
  warn: (context: object, message: string) => void;
  error: (context: object, message: string) => void;
};

const BATCH = 500;

const SETTLED_COUNTER_AGE_MS = 35 * DAY_MS;

const PERIOD_BONUS = {
  daily: {
    amount: promoRankTier.dailyBonus,
    percent: promoRankTier.dailyBonusPercent,
    netLossPercent: promoRankTier.dailyNetLossPercent,
  },
  weekly: {
    amount: promoRankTier.weeklyBonus,
    percent: promoRankTier.weeklyBonusPercent,
    netLossPercent: promoRankTier.weeklyNetLossPercent,
  },
  monthly: {
    amount: promoRankTier.monthlyBonus,
    percent: promoRankTier.monthlyBonusPercent,
    netLossPercent: promoRankTier.monthlyNetLossPercent,
  },
} as const;

export type PeriodEarnings = {
  margin: string;
  edgePercent: string | null;
  netLoss: string;
  netLossPercent: string | null;
  cap: string | null;
};

const percentOf = (base: string, percent: string | null) =>
  percent === null || moneyCompare(base, '0') <= 0
    ? '0'
    : moneyDivide(moneyScaleBy(base, percent), '100');

export function periodicBonus(earnings: PeriodEarnings): string | null {
  const earned = moneyAdd(
    percentOf(earnings.margin, earnings.edgePercent),
    percentOf(earnings.netLoss, earnings.netLossPercent),
  );
  if (moneyCompare(earned, '0') <= 0) {
    return null;
  }
  return earnings.cap === null ? earned : moneyMin(earned, earnings.cap);
}

const isClaimMode = (terms: RankPeriodicRewardTerms): terms is { payout: 'claim' } =>
  terms.payout === 'claim';

export class RankPayoutService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly grants: BonusGrantCommands | undefined,
    private readonly eligibility: LedgerPlayEligibilityPort | undefined,
    private readonly rates: ExchangeRateReader,
    private readonly wallet: WalletReader,
    private readonly events: EventBus,
    private readonly logger: Logger,
    private readonly periodicBasis: RankPeriodicBasis = 'flat',
  ) {}

  async settleLevelUps(): Promise<Granted[]> {
    const settings = await this.settingsFor('levelUp');
    if (!settings) {
      return [];
    }
    const { terms, payout } = settings;
    const owed = await this.drizzle.db
      .select({ id: promoRankLevelUp.id })
      .from(promoRankLevelUp)
      .where(isNull(promoRankLevelUp.settledAt))
      .orderBy(asc(promoRankLevelUp.reachedAt))
      .limit(BATCH);

    const granted: Granted[] = [];
    for (const { id } of owed) {
      try {
        const paid = await this.drizzle.db.transaction(async (tx) =>
          this.announced(tx, await this.settleLevelUp(tx, id, terms, payout)),
        );
        if (paid) {
          granted.push(paid);
        }
      } catch (err) {
        this.logger.error({ err, levelUpId: id }, 'rank level-up payout failed');
      }
    }
    return granted;
  }

  async announceRankChanges(): Promise<RankChanged[]> {
    const announcedTier = alias(promoRankTier, 'announced_tier');
    if (!this.eligibility) {
      this.logger.warn({}, 'rank change announcements skipped - play eligibility not bound');
      return [];
    }
    const announced: RankChanged[] = [];
    let after = '00000000-0000-0000-0000-000000000000';

    for (;;) {
      const due = await this.drizzle.db
        .select({
          userId: promoPlayerRank.userId,
          previousTierId: promoPlayerRank.announcedTierId,
          tierId: promoRankTier.id,
          position: promoRankTier.position,
          wagerThreshold: promoRankTier.wagerThreshold,
          tierName: promoRankTier.name,
          currency: promoRankTier.currency,
          rakebackPercent: promoRankTier.rakebackPercent,
          levelUpBonus: promoRankLevelUp.amount,
          dailyBonus: promoRankTier.dailyBonus,
          weeklyBonus: promoRankTier.weeklyBonus,
          monthlyBonus: promoRankTier.monthlyBonus,
          dailyBonusPercent: promoRankTier.dailyBonusPercent,
          weeklyBonusPercent: promoRankTier.weeklyBonusPercent,
          monthlyBonusPercent: promoRankTier.monthlyBonusPercent,
          dailyNetLossPercent: promoRankTier.dailyNetLossPercent,
          weeklyNetLossPercent: promoRankTier.weeklyNetLossPercent,
          monthlyNetLossPercent: promoRankTier.monthlyNetLossPercent,
        })
        .from(promoPlayerRank)
        .innerJoin(promoRankTier, eq(promoRankTier.id, promoPlayerRank.tierId))
        .leftJoin(announcedTier, eq(announcedTier.id, promoPlayerRank.announcedTierId))
        .leftJoin(
          promoRankLevelUp,
          and(
            eq(promoRankLevelUp.userId, promoPlayerRank.userId),
            eq(promoRankLevelUp.tierId, promoPlayerRank.tierId),
            or(isNull(promoRankLevelUp.outcome), eq(promoRankLevelUp.outcome, 'granted')),
            or(isNull(announcedTier.position), gt(promoRankTier.position, announcedTier.position)),
          ),
        )
        .where(
          and(
            gt(promoPlayerRank.userId, after),
            sql`${promoPlayerRank.announcedTierId} IS DISTINCT FROM ${promoPlayerRank.tierId}`,
          ),
        )
        .orderBy(asc(promoPlayerRank.userId))
        .limit(BATCH);

      for (const { wagerThreshold, ...change } of due) {
        try {
          const silent =
            moneyCompare(wagerThreshold, '0') === 0 || (await this.isBlocked(change.userId));
          const [caughtUp] = await this.drizzle.db
            .update(promoPlayerRank)
            .set({ announcedTierId: change.tierId })
            .where(
              and(
                eq(promoPlayerRank.userId, change.userId),
                eq(promoPlayerRank.tierId, change.tierId),
                change.previousTierId === null
                  ? isNull(promoPlayerRank.announcedTierId)
                  : eq(promoPlayerRank.announcedTierId, change.previousTierId),
              ),
            )
            .returning({ userId: promoPlayerRank.userId });
          if (caughtUp && !silent) {
            announced.push({ ...change, periodicBasis: this.periodicBasis });
          }
        } catch (err) {
          this.logger.error({ err, userId: change.userId }, 'rank change announcement failed');
        }
      }

      const last = due.at(-1);
      if (!last || due.length < BATCH) {
        return announced;
      }
      after = last.userId;
    }
  }

  async payPeriodic(kind: RankPeriodKind, now: Date): Promise<(Granted | Claimable)[]> {
    const settings = await this.settingsFor(kind);
    if (!settings) {
      return [];
    }
    const { anchors, paidThrough, payout, requiresActivity, minimumWager } = settings;
    const period = lastCompletePeriod(kind, now, anchors);
    const settled = paidThrough[kind];
    if (settled !== undefined && new Date(settled) >= period.end) {
      return [];
    }
    const terms = await this.pinTerms(kind, period, settings.terms);
    const claimMode = isClaimMode(terms);
    if (!claimMode && !this.grants) {
      this.logger.warn(
        { kind, sourceRef: period.sourceRef },
        'rank periodic payout skipped - pinned as a bonus with no bonus grants bound',
      );
      return [];
    }
    const bonus = PERIOD_BONUS[kind];
    const granted: (Granted | Claimable)[] = [];
    let retryRequired = false;
    let after = '00000000-0000-0000-0000-000000000000';

    for (;;) {
      const due = await this.playersOwed(kind, period, bonus, after, {
        requiresActivity,
        minimumWager,
      });

      for (const player of due) {
        const amount =
          this.periodicBasis === 'flat'
            ? player.amount
            : periodicBonus({
                margin: player.margin ?? '0',
                edgePercent: player.percent,
                netLoss: player.netLoss ?? '0',
                netLossPercent: player.netLossPercent,
                cap: player.amount,
              });
        if (amount === null || (!claimMode && (await this.isBlocked(player.userId)))) {
          continue;
        }
        const owed = { userId: player.userId, currency: player.currency, amount };
        try {
          const paid = await this.drizzle.db.transaction(async (tx) => {
            if (claimMode) {
              const blocker = await cashClaimBlocker(tx, this.eligibility, player.userId, {
                lock: true,
              });
              if (blocker) {
                this.logger.info(
                  { kind, sourceRef: period.sourceRef, userId: player.userId, blocker },
                  'rank periodic reward skipped - the player cannot claim cash',
                );
                return null;
              }
              return this.leaveClaimable(tx, owed, { kind, period, tierId: player.tierId }, payout);
            }
            const grant = await this.grant(tx, owed, period.sourceRef, terms, payout);
            return this.announced(tx, grant && { ...grant, rankBonusKind: kind });
          });
          if (paid) {
            granted.push(paid);
          }
        } catch (err) {
          const settled = err instanceof GrantRefusedError || isGrantConflict(err);
          this.logger.error(
            { err, userId: player.userId, sourceRef: period.sourceRef, settled },
            'rank periodic payout failed',
          );
          retryRequired ||= !settled;
        }
      }

      const last = due.at(-1);
      if (!last || due.length < BATCH) {
        if (retryRequired) {
          return granted;
        }
        await this.markPaid(kind, period.end);
        return granted;
      }
      after = last.userId;
    }
  }

  private async pinTerms(
    kind: RankPeriodKind,
    period: RankPeriod,
    current: RankPeriodicRewardTerms,
  ): Promise<RankPeriodicRewardTerms> {
    const db = this.drizzle.db;
    await db.transaction((tx) =>
      withAdvisoryXactLocks(tx, [periodLockKey(kind, period.sourceRef)], () =>
        tx
          .insert(promoRankPeriodPayout)
          .values({ kind, periodKey: period.sourceRef, terms: current })
          .onConflictDoNothing(),
      ),
    );
    const [pinned] = await db
      .select({ terms: promoRankPeriodPayout.terms })
      .from(promoRankPeriodPayout)
      .where(
        and(
          eq(promoRankPeriodPayout.kind, kind),
          eq(promoRankPeriodPayout.periodKey, period.sourceRef),
        ),
      );
    if (!pinned) {
      throw new Error(`rank periodic payout: no terms pinned for ${period.sourceRef}`);
    }
    if (isClaimMode(pinned.terms) !== isClaimMode(current)) {
      this.logger.warn(
        { kind, sourceRef: period.sourceRef, pinned: pinned.terms.payout ?? 'bonus' },
        'rank payout mode changed mid-period - the period finishes in the mode it started in',
      );
    }
    return pinned.terms;
  }

  private playersOwed(
    kind: RankPeriodKind,
    period: RankPeriod,
    bonus: (typeof PERIOD_BONUS)[RankPeriodKind],
    after: string,
    activity: { requiresActivity: boolean; minimumWager: string | null },
  ) {
    const columns = {
      userId: promoPlayerRank.userId,
      tierId: promoRankTier.id,
      amount: bonus.amount,
      percent: bonus.percent,
      netLossPercent: bonus.netLossPercent,
      currency: promoRankTier.currency,
    };
    const holdsAnAmount = [
      gt(promoPlayerRank.userId, after),
      this.periodicBasis === 'flat'
        ? isNotNull(bonus.amount)
        : or(isNotNull(bonus.percent), isNotNull(bonus.netLossPercent)),
    ];

    if (this.periodicBasis === 'flat' && !activity.requiresActivity) {
      return this.drizzle.db
        .select({
          ...columns,
          margin: sql<string | null>`null`,
          netLoss: sql<string | null>`null`,
        })
        .from(promoPlayerRank)
        .innerJoin(promoRankTier, eq(promoRankTier.id, promoPlayerRank.tierId))
        .where(and(...holdsAnAmount))
        .orderBy(asc(promoPlayerRank.userId))
        .limit(BATCH);
    }

    return this.drizzle.db
      .select({
        ...columns,
        margin: promoRankPeriodWager.margin,
        netLoss: promoRankPeriodWager.netLoss,
      })
      .from(promoPlayerRank)
      .innerJoin(promoRankTier, eq(promoRankTier.id, promoPlayerRank.tierId))
      .innerJoin(
        promoRankPeriodWager,
        and(
          eq(promoRankPeriodWager.userId, promoPlayerRank.userId),
          eq(promoRankPeriodWager.kind, kind),
          eq(promoRankPeriodWager.periodKey, period.sourceRef),
        ),
      )
      .where(
        and(
          ...holdsAnAmount,
          ...(activity.requiresActivity ? [eq(promoRankPeriodWager.staked, true)] : []),
          ...(activity.minimumWager === null
            ? []
            : [gte(promoRankPeriodWager.wagered, activity.minimumWager)]),
        ),
      )
      .orderBy(asc(promoPlayerRank.userId))
      .limit(BATCH);
  }

  private async settleLevelUp(
    tx: DrizzleTx,
    id: Uuid,
    terms: RankRewardTerms,
    payout: PayoutSettings,
  ) {
    const [row] = await tx
      .select({
        userId: promoRankLevelUp.userId,
        tierId: promoRankLevelUp.tierId,
        currency: promoRankLevelUp.currency,
        amount: promoRankLevelUp.amount,
      })
      .from(promoRankLevelUp)
      .where(and(eq(promoRankLevelUp.id, id), isNull(promoRankLevelUp.settledAt)))
      .for('update', { skipLocked: true });
    if (!row) {
      return null;
    }
    const settle = (outcome: string, grantId: string | null = null) =>
      tx
        .update(promoRankLevelUp)
        .set({ settledAt: new Date(), outcome, grantId })
        .where(eq(promoRankLevelUp.id, id));

    if (await this.isBlocked(row.userId, tx)) {
      await settle('restricted');
      return null;
    }
    const paid = await this.grant(tx, row, `rank-level-up:${row.tierId}`, terms, payout);
    await settle('granted', paid?.grantId ?? null);
    return paid;
  }

  private async leaveClaimable(
    tx: DrizzleTx,
    owed: { userId: Uuid; currency: string; amount: string },
    { kind, period, tierId }: { kind: RankPeriodKind; period: RankPeriod; tierId: Uuid },
    payout: PayoutSettings,
  ): Promise<Claimable | null> {
    const paid = await this.inPayoutCurrency(tx, owed, payout);
    const [row] = await tx
      .insert(promoRankPeriodicReward)
      .values({
        userId: owed.userId,
        kind,
        periodKey: period.sourceRef,
        periodStart: period.start,
        periodEnd: period.end,
        tierId,
        ladderCurrency: owed.currency,
        ladderAmount: owed.amount,
        currency: paid.currency,
        amount: paid.amount,
      })
      .onConflictDoNothing()
      .returning({ id: promoRankPeriodicReward.id, amount: promoRankPeriodicReward.amount });
    if (!row) {
      return null;
    }
    const claimable: Claimable = {
      userId: owed.userId,
      rewardId: row.id,
      kind,
      periodKey: period.sourceRef,
      currency: paid.currency,
      amount: row.amount,
    };
    await this.events.emitInTransaction(tx, 'promo.rank.reward.claimable', claimable);
    return claimable;
  }

  private async announced(tx: DrizzleTx, granted: Granted | null) {
    if (granted) {
      await this.events.emitInTransaction(tx, 'promo.bonus.granted', granted);
    }
    return granted;
  }

  private async grant(
    tx: DrizzleTx,
    owed: { userId: Uuid; currency: string; amount: string },
    sourceRef: string,
    terms: RankRewardTerms,
    payout: PayoutSettings,
  ): Promise<Granted | null> {
    if (!this.grants) {
      throw new Error('BONUS_GRANTS is not bound');
    }
    const paid = await this.inPayoutCurrency(tx, owed, payout);
    const maxBet = await this.capIn(tx, terms.maxBet, owed.currency, paid.currency);
    const outcome = await this.grants.grant(tx, {
      userId: owed.userId,
      currency: paid.currency,
      amount: paid.amount,
      source: 'rank',
      sourceRef,
      actor: { type: 'system' },
      terms: {
        wageringMultiplier: terms.wageringMultiplier,
        expiryDays: terms.expiryDays,
        ...(maxBet === null || maxBet === undefined ? {} : { maxBet }),
        ...(terms.maxWinMultiplier === null || terms.maxWinMultiplier === undefined
          ? {}
          : { maxWinMultiplier: terms.maxWinMultiplier }),
      },
    });
    if (!outcome.ok) {
      throw new GrantRefusedError(outcome.reason);
    }
    if (!outcome.created) {
      return null;
    }
    return {
      userId: owed.userId,
      grantId: outcome.grantId,
      currency: paid.currency,
      grantedAmount: paid.amount,
      wageringRequired: moneyScaleBy(paid.amount, terms.wageringMultiplier),
      source: 'rank',
      offerId: null,
    };
  }

  private async inPayoutCurrency(
    tx: DrizzleTx,
    owed: { userId: Uuid; currency: string; amount: string },
    payout: PayoutSettings,
  ) {
    const targets = await this.payoutOrder(tx, owed.userId, payout);
    if (targets.length === 0) {
      return owed;
    }
    for (const target of targets) {
      if (target === owed.currency) {
        return owed;
      }
      const amount = await this.rates.convert(owed.amount, owed.currency, target, tx);
      if (amount !== null) {
        return { userId: owed.userId, currency: target, amount };
      }
      this.logger.warn(
        { userId: owed.userId, from: owed.currency, to: target },
        'rank payout currency skipped - no rate',
      );
    }
    throw new Error(`no rate to pay a rank reward owed in ${owed.currency}`);
  }

  private async capIn(tx: DrizzleTx, cap: string | null | undefined, from: string, to: string) {
    if (cap === null || cap === undefined || from === to) {
      return cap;
    }
    const converted = await this.rates.convert(cap, from, to, tx);
    if (converted === null) {
      throw new Error(`no rate to price a rank reward's stake cap in ${to}`);
    }
    return converted;
  }

  private async payoutOrder(tx: DrizzleTx, userId: Uuid, payout: PayoutSettings) {
    const player = payout.inPlayerCurrency
      ? (await this.wallet.getBalances(userId, tx)).activeCurrency
      : null;
    return [player, payout.currency].flatMap((currency) =>
      currency === null || currency === undefined ? [] : [currency],
    );
  }

  private async settingsFor<Kind extends keyof RankRewards>(kind: Kind) {
    if (!this.eligibility) {
      this.logger.warn({ kind }, 'rank payout skipped - play eligibility not bound');
      return null;
    }
    const [config] = await this.drizzle.db
      .select({
        rewards: promoRankConfig.rewards,
        anchors: promoRankConfig.payoutAnchors,
        paidThrough: promoRankConfig.paidThrough,
        payoutCurrency: promoRankConfig.payoutCurrency,
        payInPlayerCurrency: promoRankConfig.payInPlayerCurrency,
        periodicRequiresActivity: promoRankConfig.periodicRequiresActivity,
        periodicMinimumWager: promoRankConfig.periodicMinimumWager,
      })
      .from(promoRankConfig);
    const terms: RankRewards[Kind] = config?.rewards[kind];
    if (!config || !terms) {
      this.logger.warn({ kind }, 'rank payout skipped - no terms configured for this reward');
      return null;
    }
    if (!this.grants && !('payout' in terms && terms.payout === 'claim')) {
      this.logger.warn({ kind }, 'rank payout skipped - bonus grants not bound');
      return null;
    }
    return {
      terms,
      anchors: config.anchors,
      paidThrough: config.paidThrough,
      payout: {
        currency: config.payoutCurrency,
        inPlayerCurrency: config.payInPlayerCurrency,
      },
      requiresActivity: config.periodicRequiresActivity,
      minimumWager: config.periodicMinimumWager,
    };
  }

  async pruneSettledPeriodWagers(): Promise<number> {
    const [config] = await this.drizzle.db
      .select({ paidThrough: promoRankConfig.paidThrough })
      .from(promoRankConfig);
    let pruned = 0;
    for (const kind of RANK_PERIOD_KINDS) {
      const settled = config?.paidThrough[kind];
      if (settled === undefined) {
        continue;
      }
      const before = new Date(new Date(settled).getTime() - SETTLED_COUNTER_AGE_MS);
      const deleted = await this.drizzle.db
        .delete(promoRankPeriodWager)
        .where(and(eq(promoRankPeriodWager.kind, kind), lt(promoRankPeriodWager.updatedAt, before)))
        .returning({ id: promoRankPeriodWager.id });
      pruned += deleted.length;
    }
    return pruned;
  }

  async pruneRoundWagers(now: Date): Promise<number> {
    const result = await this.drizzle.db
      .delete(promoRankRoundWager)
      .where(lt(promoRankRoundWager.createdAt, new Date(now.getTime() - SETTLED_COUNTER_AGE_MS)));
    return result.rowCount ?? 0;
  }

  private async markPaid(kind: RankPeriodKind, end: Date) {
    await this.drizzle.db.update(promoRankConfig).set({
      paidThrough: sql`${promoRankConfig.paidThrough} || ${JSON.stringify({ [kind]: end.toISOString() })}::jsonb`,
    });
  }

  private async isBlocked(userId: Uuid, tx?: DrizzleTx) {
    return (await this.eligibility?.isRestricted(userId, tx)) ?? true;
  }
}

class GrantRefusedError extends Error {
  constructor(reason: string) {
    super(`grant refused: ${reason}`);
  }
}

const isGrantConflict = (err: unknown) => err instanceof Error && err.name === 'GrantConflictError';
