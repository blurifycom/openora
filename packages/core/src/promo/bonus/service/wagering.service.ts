import { and, asc, eq, gt, inArray, isNotNull, isNull, notExists, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  type AuditWritePort,
  type BonusFreeFundsOrder,
  type BonusCloseRoundArgs,
  type BonusCompletion,
  type BonusRoundBet,
  type BonusSettleArgs,
  type BonusSettleOutcome,
  type BonusWagerArgs,
  type BonusWagerOutcome,
  type BonusWageringCommands,
  isWagerRtp,
  type Uuid,
  type WagerTrackingCommands,
} from '@openora/core/contracts';
import {
  MONEY_ZERO,
  moneyAdd,
  moneyCompare,
  moneyMax,
  moneyMultiplyDivide,
  moneySubtract,
  withAdvisoryXactLock,
  type DrizzleTx,
} from '@openora/core/server';
import {
  promoGrant,
  promoGrantEntry,
  promoGrantRound,
  type PromoGrant,
  type PromoGrantEntry,
} from '../schema/index.js';
import { isRealMoneyOnlyProduct, type StakeWagerInputs } from '../contract/index.js';
import { attributeStake } from '../shared/stake-attribution.js';
import { completeGrant } from '../shared/complete-grant.js';
import { isLiveGrantIn } from '../shared/live-grant.js';
import { effectiveContribution, weightedStake } from '../shared/wagering-weight.js';
import {
  DEFAULT_FUND_SETTINGS,
  allowedBuckets,
  betClass,
  clampCounters,
  isDepleted,
  splitAcross,
  splitWithin,
  sumSplit,
  type FundBucket,
  type FundSplit,
} from '../shared/fund-buckets.js';

type RoundKey = Pick<
  BonusCloseRoundArgs,
  'userId' | 'currency' | 'providerName' | 'externalRoundId'
>;

const isPositive = (amount: string) => moneyCompare(amount, MONEY_ZERO) > 0;

type RoundStake = {
  grantId: PromoGrant['id'];
  bonusStake: string;
  realStake: string;
  unlinkedStake: string;
  linkedStake: string;
  credited: string;
  bonusReturned: string;
  realReturned: string;
  unlinkedReturned: string;
  linkedReturned: string;
  returnedWhileLive: string;
  mayHideReturn: boolean;
};

export class WageringService implements BonusWageringCommands {
  constructor(
    private readonly audit: AuditWritePort,
    private readonly wagerTracking?: WagerTrackingCommands,
  ) {}

  async wager(tx: DrizzleTx, args: BonusWagerArgs): Promise<BonusWagerOutcome> {
    const realOnly = isRealMoneyOnlyProduct(args.context.product);
    const locked = await this.lockLiveGrants(tx, args.userId, args.currency);
    const round = { providerName: args.providerName, externalRoundId: args.externalRoundId };
    const grants = locked.map((grant) => planGrant(grant, args, realOnly));
    const [primary] = grants;

    if (!primary) {
      if (moneyCompare(args.stake, args.realAvailable) > 0) {
        return { ok: false, reason: 'insufficient_bonus', bonusAvailable: MONEY_ZERO };
      }
      return this.unattributed(tx, args);
    }

    const maxBet = realOnly ? null : strictestMaxBet(locked, args.context.product);
    if (maxBet !== null && isPositive(args.stake)) {
      const roundStake = moneyAdd(await this.outstandingRoundStake(tx, args), args.stake);
      if (moneyCompare(roundStake, maxBet) > 0) {
        return { ok: false, reason: 'max_bet_exceeded', maxBet, roundStake };
      }
    }

    let realLeft = isPositive(args.realAvailable) ? args.realAvailable : MONEY_ZERO;
    const counters = grants.map(({ grant }) => {
      const clamped = clampCounters({
        real: realLeft,
        unlinked: grant.unlinkedCash,
        linked: grant.linkedCash,
      });
      realLeft = moneySubtract(realLeft, moneyAdd(clamped.unlinked, clamped.linked));
      return clamped;
    });

    const spent = splitAcrossGrants({
      stake: args.stake,
      free: realLeft,
      grants: grants.map((plan, i) => ({
        available: {
          unlinked: counters[i]?.unlinked ?? MONEY_ZERO,
          linked: counters[i]?.linked ?? MONEY_ZERO,
          bonus: plan.grant.bonusBalance,
        },
        allowed: plan.allowed,
      })),
      order: primary.settings.freeFundsOrder,
    });
    if (spent === null) {
      if (grants.some((plan) => plan.classRestricted)) {
        const permitted = grants.reduce(
          (sum, plan, i) =>
            moneyAdd(
              sum,
              sumAllowed(
                {
                  free: MONEY_ZERO,
                  unlinked: counters[i]?.unlinked ?? MONEY_ZERO,
                  linked: counters[i]?.linked ?? MONEY_ZERO,
                  bonus: plan.grant.bonusBalance,
                },
                plan.allowed,
              ),
            ),
          realLeft,
        );
        return { ok: false, reason: 'restricted_funds', permitted };
      }
      const bonusAvailable = grants
        .filter((plan) => plan.allowed.has('bonus'))
        .reduce((sum, plan) => moneyAdd(sum, plan.grant.bonusBalance), MONEY_ZERO);
      return { ok: false, reason: 'insufficient_bonus', bonusAvailable };
    }

    const pending = await this.pendingProgress(
      tx,
      grants.map((plan) => plan.grant.id),
    );
    const attribution = attributeStake(
      grants.map((plan, i) => {
        const own = spent.grants[i] ?? EMPTY_GRANT_SPEND;
        const room = moneySubtract(
          moneySubtract(plan.grant.wageringRequired, plan.grant.wageringProgress),
          pending.get(plan.grant.id) ?? MONEY_ZERO,
        );
        return {
          id: plan.grant.id,
          headroom: isPositive(room) ? room : MONEY_ZERO,
          percent: plan.percent,
          bonusStake: sumOf(own.bonus, sumOf(own.unlinked, own.linked)),
        };
      }),
      spent.free,
    );

    if (!attribution.some((share) => isPositive(share.bonusStake) || isPositive(share.progress))) {
      return this.unattributed(tx, args);
    }

    const balanceAfter = new Map(grants.map(({ grant }) => [grant.id, grant.bonusBalance]));
    let attributedTo: PromoGrant['id'] | null = null;
    let bonusSpent = MONEY_ZERO;
    let weightedAmount = MONEY_ZERO;
    for (const [i, share] of attribution.entries()) {
      const plan = grants[i];
      if (!plan) {
        continue;
      }
      const own = spent.grants[i] ?? EMPTY_GRANT_SPEND;
      weightedAmount = sumOf(
        weightedAmount,
        weightedStake(sumOf(share.bonusStake, share.realStake), plan.percent),
      );
      const touched =
        isPositive(share.bonusStake) || isPositive(share.realStake) || isPositive(share.progress);
      if (!touched) {
        continue;
      }
      const after = await this.spend(
        tx,
        plan.grant.id,
        { free: MONEY_ZERO, ...own },
        counters[i] ?? EMPTY_COUNTERS,
      );
      if (after === null) {
        throw new Error(`bonus grant ${plan.grant.id} refused a stake it was locked to cover`);
      }
      balanceAfter.set(plan.grant.id, after.balanceAfter);
      bonusSpent = sumOf(bonusSpent, own.bonus);
      attributedTo ??= plan.grant.id;

      await tx.insert(promoGrantEntry).values({
        grantId: plan.grant.id,
        userId: args.userId,
        currency: args.currency,
        type: 'stake',
        bonusAmount: `-${own.bonus}`,
        realAmount: sumOf(share.realStake, sumOf(own.unlinked, own.linked)),
        unlinkedAmount: own.unlinked,
        linkedAmount: own.linked,
        wageringDelta: MONEY_ZERO,
        wagerInputs: plan.wagerInputs,
        balanceAfter: after.balanceAfter,
        walletTransactionId: args.walletTransactionId,
        ...round,
      });
      await this.openRound(tx, args, { grantId: plan.grant.id, weighted: share.progress });
    }

    const walletCredits =
      (await this.wagerTracking?.recordWager(tx, {
        userId: args.userId,
        currency: args.currency,
        amount: args.stake,
        weightedAmount: realOnly ? args.stake : weightedAmount,
        realAmount: moneySubtract(args.stake, bonusSpent),
        context: args.context,
        round,
      })) ?? [];

    return {
      ok: true,
      grantId: attributedTo,
      bonusSpent,
      weightedAmount: realOnly ? MONEY_ZERO : weightedAmount,
      bonusBalanceAfter: [...balanceAfter.values()].reduce(sumOf, MONEY_ZERO),
      walletCredits,
    };
  }

  private async unattributed(tx: DrizzleTx, args: BonusWagerArgs): Promise<BonusWagerOutcome> {
    const walletCredits =
      (await this.wagerTracking?.recordWager(tx, {
        userId: args.userId,
        currency: args.currency,
        amount: args.stake,
        weightedAmount: args.stake,
        realAmount: args.stake,
        context: args.context,
        round: { providerName: args.providerName, externalRoundId: args.externalRoundId },
      })) ?? [];
    return {
      ok: true,
      grantId: null,
      bonusSpent: MONEY_ZERO,
      weightedAmount: MONEY_ZERO,
      bonusBalanceAfter: MONEY_ZERO,
      walletCredits,
    };
  }

  async settle(tx: DrizzleTx, args: BonusSettleArgs): Promise<BonusSettleOutcome> {
    return withAdvisoryXactLock(tx, roundLockKey(args), async () => {
      const outcome = await this.settleLocked(tx, args);
      if (args.final) {
        await this.closeTracking(tx, args);
      }
      return outcome;
    });
  }

  async closeRound(
    tx: DrizzleTx,
    args: BonusCloseRoundArgs,
  ): Promise<{ completed: BonusCompletion[] }> {
    return withAdvisoryXactLock(tx, roundLockKey(args), async () => {
      const grantIds = await this.settleRound(tx, args);
      await this.closeTracking(tx, args);
      return { completed: await this.resolveAll(tx, grantIds, args.realBalance) };
    });
  }

  private async settleLocked(tx: DrizzleTx, args: BonusSettleArgs): Promise<BonusSettleOutcome> {
    const lockedGrantIds = await this.lockRoundGrants(tx, args);
    const stakes = await this.roundStakes(tx, args, args.round?.reversedAt);
    const reversal = args.kind === 'bet_reversal';

    if (stakes.length === 0) {
      await (reversal
        ? this.reverseTracking(tx, args, args.amount)
        : this.winTracking(tx, args, args.amount));
      return { bonusShare: MONEY_ZERO, realShare: args.amount, completed: [] };
    }

    const outstanding = stakes.map((stake) => outstandingOf(stake));
    const attributed = outstanding.reduce(
      (sum, row) => moneyAdd(sum, moneyAdd(row.bonus, row.realTotal)),
      MONEY_ZERO,
    );
    const pots = potsOf(outstanding, unattributedOutstanding(args, attributed));
    const shares = reversal
      ? await this.reversalShares(tx, args, stakes, pots)
      : winShares(args, stakes, pots);
    const slices = outstanding.map((row, i) => ({
      row,
      slice: sliceOf(shares, i, outstanding.length),
    }));
    const bonusReturned = slices.reduce((sum, { slice }) => moneyAdd(sum, slice.bonus), MONEY_ZERO);
    const realReturned = moneySubtract(args.amount, bonusReturned);
    await (reversal
      ? this.reverseTracking(tx, args, realReturned)
      : this.winTracking(tx, args, realReturned));

    let settled = MONEY_ZERO;
    let forfeited = MONEY_ZERO;
    for (const { row, slice } of slices) {
      const realSlice = moneyAdd(slice.free, moneyAdd(slice.unlinked, slice.linked));
      if (!isPositive(slice.bonus) && !isPositive(realSlice)) {
        continue;
      }

      const applied = reversal
        ? await this.reverseRound(tx, args, { outstanding: row, slice })
        : await this.creditBonus(tx, row.stake.grantId, slice);
      if (applied === null) {
        forfeited = moneyAdd(
          forfeited,
          await this.settleClosedGrant(tx, args, { grantId: row.stake.grantId, slice, realSlice }),
        );
        continue;
      }
      settled = moneyAdd(settled, slice.bonus);

      await tx.insert(promoGrantEntry).values({
        grantId: row.stake.grantId,
        userId: args.userId,
        currency: args.currency,
        type: reversal ? 'reversal' : 'win',
        bonusAmount: slice.bonus,
        realAmount: realSlice,
        unlinkedAmount: slice.unlinked,
        linkedAmount: slice.linked,
        wageringDelta: reversal ? `-${applied.progressReversed}` : MONEY_ZERO,
        balanceAfter: applied.balanceAfter,
        providerName: args.providerName,
        externalRoundId: args.externalRoundId,
        walletTransactionId: args.walletTransactionId,
      });
    }

    const realShare = moneySubtract(moneySubtract(args.amount, settled), forfeited);
    const attributedReturned = slices.reduce(
      (sum, { slice }) => moneyAdd(sum, sumSplit(slice)),
      MONEY_ZERO,
    );
    const fullyReversed = reversal && moneyCompare(attributedReturned, attributed) >= 0;
    if (!args.final && !fullyReversed) {
      return { bonusShare: settled, realShare, completed: [] };
    }
    const grantIds = await this.settleRound(tx, args, lockedGrantIds);
    const completed = await this.resolveAll(tx, grantIds, moneyAdd(args.realBalance, realShare));
    return { bonusShare: settled, realShare, completed };
  }

  private async reversalShares(
    tx: DrizzleTx,
    args: BonusSettleArgs,
    stakes: readonly RoundStake[],
    pots: readonly string[],
  ): Promise<string[]> {
    const payable = withHiddenReturns(stakes, pots);
    const funding = await this.reversedBetFunding(tx, args, stakes, payable);
    const shares = splitWithin(args.amount, funding ?? pots, payable);
    if (shares === null) {
      throw new Error(
        `a reversal of ${args.amount} is over what round ${args.externalRoundId} has outstanding`,
      );
    }
    return shares;
  }

  private async reversedBetFunding(
    tx: DrizzleTx,
    args: BonusSettleArgs,
    stakes: readonly RoundStake[],
    pots: readonly string[],
  ): Promise<string[] | null> {
    const named = args.round?.namedBet;
    const bets = named ? [named] : (args.round?.sameAmountBets ?? []);
    if (bets.length === 0) {
      return null;
    }
    const refunds = named ? [] : (args.round?.sameAmountRefunds ?? []);
    const entries = await this.moveEntries(tx, args, [...bets, ...refunds]);
    const staked = entries.filter((entry) => entry.type === 'stake');
    const returned = entries.filter((entry) => entry.type !== 'stake');
    const fundings = bets.flatMap((bet) => {
      const funding = moveFunding(bet, staked, stakes);
      return funding === null ? [] : [funding];
    });
    if (named) {
      return fundings[0] ?? null;
    }
    const open = refunds.reduce(
      (left, refund) => withoutFunding(left, moveFunding(refund, returned, stakes)),
      fundings,
    );
    return open.find((funding) => fitsPots(funding, pots)) ?? null;
  }

  private async moveEntries(tx: DrizzleTx, args: RoundKey, moves: readonly BonusRoundBet[]) {
    return tx
      .select({
        type: promoGrantEntry.type,
        grantId: promoGrantEntry.grantId,
        bonusAmount: promoGrantEntry.bonusAmount,
        realAmount: promoGrantEntry.realAmount,
        unlinkedAmount: promoGrantEntry.unlinkedAmount,
        linkedAmount: promoGrantEntry.linkedAmount,
        walletTransactionId: promoGrantEntry.walletTransactionId,
        createdAt: promoGrantEntry.createdAt,
      })
      .from(promoGrantEntry)
      .where(
        and(
          entryRoundWhere(args),
          inArray(promoGrantEntry.type, ['stake', 'reversal', 'forfeit', 'convert']),
          or(
            isNull(promoGrantEntry.walletTransactionId),
            inArray(
              promoGrantEntry.walletTransactionId,
              moves.map((move) => move.transactionId),
            ),
          ),
        ),
      );
  }

  private async settleClosedGrant(
    tx: DrizzleTx,
    args: BonusSettleArgs,
    {
      grantId,
      slice,
      realSlice,
    }: { grantId: PromoGrant['id']; slice: FundSplit; realSlice: string },
  ): Promise<string> {
    const reversal = args.kind === 'bet_reversal';
    const keepsBonus = (await this.grantStatus(tx, grantId)) === 'completed';
    const entry = {
      grantId,
      userId: args.userId,
      currency: args.currency,
      bonusAmount: MONEY_ZERO,
      balanceAfter: await this.grantBalance(tx, grantId),
      providerName: args.providerName,
      externalRoundId: args.externalRoundId,
      walletTransactionId: args.walletTransactionId,
    };
    if (reversal) {
      await tx.insert(promoGrantEntry).values({
        ...entry,
        type: 'reversal',
        realAmount: realSlice,
        unlinkedAmount: slice.unlinked,
        linkedAmount: slice.linked,
      });
    }
    if (reversal || (isPositive(slice.bonus) && !keepsBonus)) {
      await tx.insert(promoGrantEntry).values({
        ...entry,
        type: keepsBonus ? 'convert' : 'forfeit',
        realAmount: slice.bonus,
      });
    }
    return keepsBonus ? MONEY_ZERO : slice.bonus;
  }

  private async reverseTracking(tx: DrizzleTx, args: BonusSettleArgs, realAmount: string) {
    if (!isPositive(realAmount)) {
      return;
    }
    await this.wagerTracking?.reverseWager?.(tx, {
      userId: args.userId,
      currency: args.currency,
      round: { providerName: args.providerName, externalRoundId: args.externalRoundId },
      realAmount,
    });
  }

  private async closeTracking(tx: DrizzleTx, args: BonusCloseRoundArgs) {
    await this.wagerTracking?.closeRound?.(tx, {
      userId: args.userId,
      currency: args.currency,
      round: { providerName: args.providerName, externalRoundId: args.externalRoundId },
    });
  }

  private async winTracking(tx: DrizzleTx, args: BonusSettleArgs, realAmount: string) {
    if (!isPositive(realAmount)) {
      return;
    }
    await this.wagerTracking?.recordWin?.(tx, {
      userId: args.userId,
      currency: args.currency,
      round: { providerName: args.providerName, externalRoundId: args.externalRoundId },
      realAmount,
    });
  }

  private async outstandingRoundStake(tx: DrizzleTx, args: BonusWagerArgs): Promise<string> {
    const rows = await this.roundStakes(tx, args);
    return rows.reduce(
      (sum, row) =>
        moneyAdd(
          sum,
          moneySubtract(moneyAdd(row.bonusStake, row.realStake), row.returnedWhileLive),
        ),
      MONEY_ZERO,
    );
  }

  private async lockLiveGrants(tx: DrizzleTx, userId: Uuid, currency: string) {
    const rows = await tx
      .select({
        id: promoGrant.id,
        grantedAmount: promoGrant.grantedAmount,
        bonusBalance: promoGrant.bonusBalance,
        unlinkedCash: promoGrant.unlinkedCash,
        linkedCash: promoGrant.linkedCash,
        wageringRequired: promoGrant.wageringRequired,
        wageringProgress: promoGrant.wageringProgress,
        terms: promoGrant.terms,
        expiresAt: promoGrant.expiresAt,
        createdAt: promoGrant.createdAt,
      })
      .from(promoGrant)
      .where(isLiveGrantIn(userId, currency))
      .orderBy(asc(promoGrant.id))
      .for('update');
    return rows.sort(
      (a, b) =>
        a.expiresAt.getTime() - b.expiresAt.getTime() ||
        a.createdAt.getTime() - b.createdAt.getTime() ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  }

  private async spend(
    tx: DrizzleTx,
    grantId: PromoGrant['id'],
    split: FundSplit,
    counters: { unlinked: string; linked: string },
  ) {
    const [row] = await tx
      .update(promoGrant)
      .set({
        bonusBalance: sql`${promoGrant.bonusBalance} - ${split.bonus}::numeric`,
        unlinkedCash: moneySubtract(counters.unlinked, split.unlinked),
        linkedCash: moneySubtract(counters.linked, split.linked),
      })
      .where(
        and(
          eq(promoGrant.id, grantId),
          sql`${promoGrant.bonusBalance} >= ${split.bonus}::numeric`,
          eq(promoGrant.status, 'active'),
        ),
      )
      .returning({ balanceAfter: promoGrant.bonusBalance });
    return row ?? null;
  }

  private async openRound(
    tx: DrizzleTx,
    args: BonusWagerArgs,
    { grantId, weighted }: { grantId: PromoGrant['id']; weighted: string },
  ) {
    await tx
      .insert(promoGrantRound)
      .values({
        grantId,
        userId: args.userId,
        currency: args.currency,
        providerName: args.providerName,
        externalRoundId: args.externalRoundId,
        progressPending: weighted,
      })
      .onConflictDoUpdate({
        target: [
          promoGrantRound.grantId,
          promoGrantRound.providerName,
          promoGrantRound.externalRoundId,
        ],
        set: {
          settledAt: null,
          progressPending: sql`${promoGrantRound.progressPending} + ${weighted}::numeric`,
        },
      });
  }

  private async pendingProgress(
    tx: DrizzleTx,
    grantIds: PromoGrant['id'][],
  ): Promise<Map<PromoGrant['id'], string>> {
    if (grantIds.length === 0) {
      return new Map();
    }
    const rows = await tx
      .select({
        grantId: promoGrantRound.grantId,
        pending: sql<string>`sum(${promoGrantRound.progressPending})`,
      })
      .from(promoGrantRound)
      .where(
        and(
          inArray(promoGrantRound.grantId, grantIds),
          isNull(promoGrantRound.settledAt),
          gt(promoGrantRound.progressPending, MONEY_ZERO),
        ),
      )
      .groupBy(promoGrantRound.grantId);
    return new Map(rows.map((row) => [row.grantId, row.pending]));
  }

  private async lockRoundGrants(tx: DrizzleTx, args: RoundKey): Promise<PromoGrant['id'][]> {
    const rows = await tx
      .selectDistinct({ grantId: promoGrantRound.grantId })
      .from(promoGrantRound)
      .where(roundWhere(args));
    const ids = rows.map((row) => row.grantId).sort();
    if (ids.length > 0) {
      await tx
        .select({ id: promoGrant.id })
        .from(promoGrant)
        .where(inArray(promoGrant.id, ids))
        .orderBy(asc(promoGrant.id))
        .for('update');
    }
    return ids;
  }

  private async settleRound(
    tx: DrizzleTx,
    args: RoundKey,
    lockedGrantIds?: PromoGrant['id'][],
  ): Promise<PromoGrant['id'][]> {
    const grantIds = lockedGrantIds ?? (await this.lockRoundGrants(tx, args));
    if (grantIds.length === 0) {
      return [];
    }
    const rounds = await tx
      .select({
        id: promoGrantRound.id,
        grantId: promoGrantRound.grantId,
        progressPending: promoGrantRound.progressPending,
      })
      .from(promoGrantRound)
      .where(
        and(
          roundWhere(args),
          inArray(promoGrantRound.grantId, grantIds),
          or(isNull(promoGrantRound.settledAt), gt(promoGrantRound.progressPending, MONEY_ZERO)),
        ),
      )
      .orderBy(asc(promoGrantRound.grantId))
      .for('update');
    if (rounds.length === 0) {
      return [];
    }
    await tx
      .update(promoGrantRound)
      .set({
        settledAt: sql`coalesce(${promoGrantRound.settledAt}, now())`,
        progressPending: MONEY_ZERO,
      })
      .where(
        inArray(
          promoGrantRound.id,
          rounds.map((round) => round.id),
        ),
      );
    for (const round of rounds) {
      if (isPositive(round.progressPending)) {
        await this.creditProgress(tx, args, {
          grantId: round.grantId,
          pending: round.progressPending,
        });
      }
    }
    return [...new Set(rounds.map((round) => round.grantId))].sort();
  }

  private async creditProgress(
    tx: DrizzleTx,
    args: RoundKey,
    { grantId, pending }: { grantId: PromoGrant['id']; pending: string },
  ) {
    const [grant] = await tx
      .select({
        wageringRequired: promoGrant.wageringRequired,
        wageringProgress: promoGrant.wageringProgress,
        bonusBalance: promoGrant.bonusBalance,
      })
      .from(promoGrant)
      .where(and(eq(promoGrant.id, grantId), eq(promoGrant.status, 'active')));
    if (!grant) {
      return;
    }
    const headroom = moneySubtract(grant.wageringRequired, grant.wageringProgress);
    const credited = moneyCompare(pending, headroom) < 0 ? pending : headroom;
    if (!isPositive(credited)) {
      return;
    }
    await tx
      .update(promoGrant)
      .set({ wageringProgress: sql`${promoGrant.wageringProgress} + ${credited}::numeric` })
      .where(eq(promoGrant.id, grantId));
    await tx.insert(promoGrantEntry).values({
      grantId,
      userId: args.userId,
      currency: args.currency,
      type: 'progress',
      bonusAmount: MONEY_ZERO,
      wageringDelta: credited,
      balanceAfter: grant.bonusBalance,
      providerName: args.providerName,
      externalRoundId: args.externalRoundId,
    });
  }

  private async resolveAll(
    tx: DrizzleTx,
    grantIds: PromoGrant['id'][],
    realBalance: string,
  ): Promise<BonusCompletion[]> {
    const completed: BonusCompletion[] = [];
    for (const grantId of grantIds) {
      const outcome = await this.resolveIdle(tx, grantId, realBalance);
      if (outcome !== null) {
        completed.push(outcome);
      }
    }
    return completed;
  }

  private async resolveIdle(
    tx: DrizzleTx,
    grantId: PromoGrant['id'],
    realBalance: string,
  ): Promise<BonusCompletion | null> {
    const [grant] = await tx
      .select()
      .from(promoGrant)
      .where(and(eq(promoGrant.id, grantId), eq(promoGrant.status, 'active')))
      .for('update');
    if (!grant) {
      return null;
    }
    const [open] = await tx
      .select({ id: promoGrantRound.id })
      .from(promoGrantRound)
      .where(and(eq(promoGrantRound.grantId, grantId), isNull(promoGrantRound.settledAt)))
      .limit(1);
    if (open) {
      return null;
    }

    if (moneyCompare(grant.wageringProgress, grant.wageringRequired) >= 0) {
      return completeGrant(tx, grant);
    }

    const counters = clampCounters({
      real: realBalance,
      unlinked: grant.unlinkedCash,
      linked: grant.linkedCash,
    });
    const total = moneyAdd(grant.bonusBalance, moneyAdd(counters.unlinked, counters.linked));
    if (isDepleted(total, grant.terms.dustThreshold ?? MONEY_ZERO)) {
      await this.deplete(tx, grant, total);
    }
    return null;
  }

  private async deplete(tx: DrizzleTx, grant: PromoGrant, total: string) {
    await tx
      .update(promoGrant)
      .set({
        status: 'depleted',
        bonusBalance: MONEY_ZERO,
        unlinkedCash: MONEY_ZERO,
        linkedCash: MONEY_ZERO,
        closedAt: sql`now()`,
      })
      .where(eq(promoGrant.id, grant.id));
    if (isPositive(grant.bonusBalance)) {
      await tx.insert(promoGrantEntry).values({
        grantId: grant.id,
        userId: grant.userId,
        currency: grant.currency,
        type: 'forfeit',
        bonusAmount: `-${grant.bonusBalance}`,
        balanceAfter: MONEY_ZERO,
      });
    }
    await this.audit.recordInTransaction(tx, {
      actorType: 'system',
      action: 'promo.bonus.depleted',
      resourceType: 'promo_grant',
      resourceId: grant.id,
      before: {
        status: grant.status,
        bonusBalance: grant.bonusBalance,
        linkedCash: grant.linkedCash,
        unlinkedCash: grant.unlinkedCash,
        wageringProgress: grant.wageringProgress,
      },
      after: {
        userId: grant.userId,
        status: 'depleted',
        remaining: total,
        dustThreshold: grant.terms.dustThreshold ?? MONEY_ZERO,
      },
    });
  }

  private async roundStakes(
    tx: DrizzleTx,
    args: RoundKey,
    reversedAt: readonly Date[] = [],
  ): Promise<RoundStake[]> {
    const onStake = sql`${promoGrantEntry.type} = 'stake'`;
    const onReversal = sql`${promoGrantEntry.type} = 'reversal'`;
    const always = sql`true`;
    const reversals = tx
      .select({ id: promoGrantEntry.walletTransactionId })
      .from(promoGrantEntry)
      .where(
        and(
          entryRoundWhere(args),
          eq(promoGrantEntry.type, 'reversal'),
          isNotNull(promoGrantEntry.walletTransactionId),
        ),
      );
    const onUnlinkedReturn = and(
      isNull(promoGrantEntry.walletTransactionId),
      inArray(
        sql`date_trunc('milliseconds', ${promoGrantEntry.createdAt})`,
        reversedAt.map((at) => sql`${at.toISOString()}::timestamptz`),
      ),
    );
    const onClosedReturn = and(
      inArray(promoGrantEntry.type, ['forfeit', 'convert']),
      or(inArray(promoGrantEntry.walletTransactionId, reversals), onUnlinkedReturn),
    );
    const bonusReturned = sql`case when ${onReversal} then ${promoGrantEntry.bonusAmount} when ${onClosedReturn} then ${promoGrantEntry.realAmount} else 0 end`;
    const realReturned = sql`case when ${onReversal} then ${promoGrantEntry.realAmount} else 0 end`;
    const closing = alias(promoGrantEntry, 'closing');
    const whileLive = and(
      onReversal,
      notExists(
        tx
          .select({ id: closing.id })
          .from(closing)
          .where(
            and(
              eq(closing.grantId, promoGrantEntry.grantId),
              eq(closing.walletTransactionId, promoGrantEntry.walletTransactionId),
              inArray(closing.type, ['forfeit', 'convert']),
            ),
          ),
      ),
    );
    const total = (
      when: typeof onStake,
      column: (typeof promoGrantEntry)[
        | 'realAmount'
        | 'unlinkedAmount'
        | 'linkedAmount'
        | 'wageringDelta'
        | 'bonusAmount'],
    ) => sql<string>`sum(case when ${when} then ${column} else 0 end)::text`;
    return tx
      .select({
        grantId: promoGrantEntry.grantId,
        bonusStake: sql<string>`(-sum(case when ${onStake} then ${promoGrantEntry.bonusAmount} else 0 end))::text`,
        realStake: total(onStake, promoGrantEntry.realAmount),
        unlinkedStake: total(onStake, promoGrantEntry.unlinkedAmount),
        linkedStake: total(onStake, promoGrantEntry.linkedAmount),
        credited: total(always, promoGrantEntry.wageringDelta),
        bonusReturned: sql<string>`sum(${bonusReturned})::text`,
        realReturned: sql<string>`sum(${realReturned})::text`,
        unlinkedReturned: total(onReversal, promoGrantEntry.unlinkedAmount),
        linkedReturned: total(onReversal, promoGrantEntry.linkedAmount),
        returnedWhileLive: sql<string>`sum(case when ${whileLive} then ${promoGrantEntry.bonusAmount} + ${promoGrantEntry.realAmount} else 0 end)::text`,
        mayHideReturn: sql<boolean>`${promoGrant.closedAt} is not null and bool_or(${onStake} and ${promoGrantEntry.walletTransactionId} is null)`,
      })
      .from(promoGrantEntry)
      .innerJoin(promoGrant, eq(promoGrant.id, promoGrantEntry.grantId))
      .where(
        and(
          entryRoundWhere(args),
          inArray(promoGrantEntry.type, ['stake', 'reversal', 'progress', 'forfeit', 'convert']),
        ),
      )
      .groupBy(promoGrantEntry.grantId, promoGrant.closedAt)
      .orderBy(asc(promoGrantEntry.grantId));
  }

  private async grantStatus(tx: DrizzleTx, grantId: PromoGrant['id']) {
    const [row] = await tx
      .select({ status: promoGrant.status })
      .from(promoGrant)
      .where(eq(promoGrant.id, grantId));
    return row?.status ?? null;
  }

  private async grantBalance(tx: DrizzleTx, grantId: PromoGrant['id']) {
    const [row] = await tx
      .select({ bonusBalance: promoGrant.bonusBalance })
      .from(promoGrant)
      .where(eq(promoGrant.id, grantId));
    return row?.bonusBalance ?? MONEY_ZERO;
  }

  private async creditBonus(tx: DrizzleTx, grantId: PromoGrant['id'], slice: FundSplit) {
    const [row] = await tx
      .update(promoGrant)
      .set(returnTo(slice))
      .where(and(eq(promoGrant.id, grantId), eq(promoGrant.status, 'active')))
      .returning({ balanceAfter: promoGrant.bonusBalance });
    return row ? { balanceAfter: row.balanceAfter, progressReversed: MONEY_ZERO } : null;
  }

  private async reverseRound(
    tx: DrizzleTx,
    args: RoundKey,
    { outstanding, slice }: { outstanding: Outstanding; slice: FundSplit },
  ) {
    const { stake } = outstanding;
    const total = moneyAdd(outstanding.bonus, outstanding.realTotal);
    const returned = moneyAdd(
      moneyAdd(slice.bonus, slice.free),
      moneyAdd(slice.unlinked, slice.linked),
    );
    const shareOf = (amount: string) =>
      isPositive(total) && isPositive(amount)
        ? moneyMultiplyDivide(amount, returned, total)
        : MONEY_ZERO;
    const progressReversed = shareOf(stake.credited);
    const [row] = await tx
      .update(promoGrant)
      .set({
        ...returnTo(slice),
        wageringProgress: sql`GREATEST(0, ${promoGrant.wageringProgress} - ${progressReversed}::numeric)`,
      })
      .where(and(eq(promoGrant.id, stake.grantId), eq(promoGrant.status, 'active')))
      .returning({ balanceAfter: promoGrant.bonusBalance });
    if (!row) {
      return null;
    }
    const [round] = await tx
      .select({ id: promoGrantRound.id, progressPending: promoGrantRound.progressPending })
      .from(promoGrantRound)
      .where(and(roundWhere(args), eq(promoGrantRound.grantId, stake.grantId)))
      .for('update');
    const pendingReversed = round ? shareOf(round.progressPending) : MONEY_ZERO;
    if (round && isPositive(pendingReversed)) {
      await tx
        .update(promoGrantRound)
        .set({
          progressPending: sql`GREATEST(0, ${promoGrantRound.progressPending} - ${pendingReversed}::numeric)`,
        })
        .where(eq(promoGrantRound.id, round.id));
    }
    return { balanceAfter: row.balanceAfter, progressReversed };
  }
}

function roundLockKey(args: RoundKey) {
  return `promo-round-settle:${args.userId}:${args.providerName}:${args.currency}:${args.externalRoundId}`;
}

function roundWhere(args: RoundKey) {
  return and(
    eq(promoGrantRound.userId, args.userId),
    eq(promoGrantRound.currency, args.currency),
    eq(promoGrantRound.providerName, args.providerName),
    eq(promoGrantRound.externalRoundId, args.externalRoundId),
  );
}

function entryRoundWhere(args: RoundKey) {
  return and(
    eq(promoGrantEntry.userId, args.userId),
    eq(promoGrantEntry.currency, args.currency),
    eq(promoGrantEntry.providerName, args.providerName),
    eq(promoGrantEntry.externalRoundId, args.externalRoundId),
  );
}

function sumAllowed(available: FundSplit, allowed: ReadonlySet<FundBucket>): string {
  return [...allowed].reduce((sum, bucket) => moneyAdd(sum, available[bucket]), MONEY_ZERO);
}

type Outstanding = ReturnType<typeof outstandingOf>;

function outstandingOf(stake: RoundStake) {
  const unlinked = moneySubtract(stake.unlinkedStake, stake.unlinkedReturned);
  const linked = moneySubtract(stake.linkedStake, stake.linkedReturned);
  const realTotal = moneySubtract(stake.realStake, stake.realReturned);
  const free = moneySubtract(realTotal, moneyAdd(unlinked, linked));
  return {
    stake,
    bonus: moneySubtract(stake.bonusStake, stake.bonusReturned),
    unlinked,
    linked,
    free: isPositive(free) ? free : MONEY_ZERO,
    realTotal,
  };
}

const notNegative = (amount: string) => moneyMax(amount, MONEY_ZERO);

function potsOf(rows: readonly FundSplit[], unattributed: string): string[] {
  return [
    ...rows.map((row) => row.bonus),
    ...rows.map((row) => row.linked),
    ...rows.map((row) => row.unlinked),
    ...rows.map((row) => row.free),
    unattributed,
  ].map(notNegative);
}

function sliceOf(shares: readonly string[], i: number, count: number): FundSplit {
  return {
    bonus: shares[i] ?? MONEY_ZERO,
    linked: shares[count + i] ?? MONEY_ZERO,
    unlinked: shares[2 * count + i] ?? MONEY_ZERO,
    free: shares[3 * count + i] ?? MONEY_ZERO,
  };
}

function withHiddenReturns(stakes: readonly RoundStake[], pots: readonly string[]): string[] {
  const hidden = stakes
    .filter((stake) => stake.mayHideReturn)
    .map(outstandingOf)
    .reduce((sum, row) => moneyAdd(sum, moneyAdd(row.bonus, row.realTotal)), MONEY_ZERO);
  return pots.map((pot, i) => (i === pots.length - 1 ? moneyAdd(pot, notNegative(hidden)) : pot));
}

function unattributedOutstanding(args: BonusSettleArgs, attributed: string): string {
  if (args.round) {
    return moneySubtract(moneySubtract(args.round.staked, args.round.reversedBefore), attributed);
  }
  return args.kind === 'bet_reversal' ? moneySubtract(args.amount, attributed) : MONEY_ZERO;
}

function winShares(
  args: BonusSettleArgs,
  stakes: readonly RoundStake[],
  pots: readonly string[],
): string[] {
  const outstanding = splitAcross(args.amount, pots);
  if (outstanding !== null) {
    return outstanding;
  }
  const staked = stakes.map((stake) =>
    outstandingOf({
      ...stake,
      bonusReturned: MONEY_ZERO,
      realReturned: MONEY_ZERO,
      unlinkedReturned: MONEY_ZERO,
      linkedReturned: MONEY_ZERO,
    }),
  );
  const attributed = staked.reduce((sum, row) => moneyAdd(sum, sumSplit(row)), MONEY_ZERO);
  const unattributed = moneySubtract(args.round?.staked ?? attributed, attributed);
  return (
    splitAcross(args.amount, potsOf(staked, unattributed)) ??
    pots.map((_, i) => (i === pots.length - 1 ? args.amount : MONEY_ZERO))
  );
}

function fitsPots(funding: readonly string[], pots: readonly string[]): boolean {
  return funding.every((amount, i) => moneyCompare(amount, pots[i] ?? MONEY_ZERO) <= 0);
}

function withoutFunding(fundings: string[][], used: readonly string[] | null): string[][] {
  const at = fundings.findIndex((funding) =>
    funding.every((amount, i) => used?.[i] !== undefined && moneyCompare(amount, used[i]) === 0),
  );
  return fundings.filter((_, i) => i !== at);
}

const isClosedReturn = ({ type }: Pick<PromoGrantEntry, 'type'>) =>
  type === 'forfeit' || type === 'convert';

function bonusMoved(entry: Pick<PromoGrantEntry, 'type' | 'bonusAmount' | 'realAmount'>): string {
  if (isClosedReturn(entry)) {
    return entry.realAmount;
  }
  return entry.type === 'stake' ? moneySubtract(MONEY_ZERO, entry.bonusAmount) : entry.bonusAmount;
}

function realMoved(entry: Pick<PromoGrantEntry, 'type' | 'realAmount'>): string {
  return isClosedReturn(entry) ? MONEY_ZERO : entry.realAmount;
}

function moveFunding(
  move: BonusRoundBet,
  entries: readonly Pick<
    PromoGrantEntry,
    | 'type'
    | 'grantId'
    | 'bonusAmount'
    | 'realAmount'
    | 'unlinkedAmount'
    | 'linkedAmount'
    | 'walletTransactionId'
    | 'createdAt'
  >[],
  stakes: readonly RoundStake[],
): string[] | null {
  const own = entries.filter((entry) =>
    entry.walletTransactionId === null
      ? entry.createdAt.getTime() === move.placedAt.getTime()
      : entry.walletTransactionId === move.transactionId,
  );
  const rows = stakes.map(({ grantId }) =>
    own
      .filter((entry) => entry.grantId === grantId)
      .reduce<FundSplit>(
        (sum, entry) => ({
          bonus: moneyAdd(sum.bonus, bonusMoved(entry)),
          linked: moneyAdd(sum.linked, entry.linkedAmount),
          unlinked: moneyAdd(sum.unlinked, entry.unlinkedAmount),
          free: moneyAdd(
            sum.free,
            moneySubtract(realMoved(entry), moneyAdd(entry.linkedAmount, entry.unlinkedAmount)),
          ),
        }),
        { free: MONEY_ZERO, ...EMPTY_GRANT_SPEND },
      ),
  );
  const attributed = rows.reduce((sum, row) => moneyAdd(sum, sumSplit(row)), MONEY_ZERO);
  const unattributed = moneySubtract(move.amount, attributed);
  return moneyCompare(unattributed, MONEY_ZERO) < 0 ? null : potsOf(rows, unattributed);
}

function returnTo(slice: FundSplit) {
  return {
    bonusBalance: sql`${promoGrant.bonusBalance} + ${slice.bonus}::numeric`,
    unlinkedCash: sql`${promoGrant.unlinkedCash} + ${slice.unlinked}::numeric`,
    linkedCash: sql`${promoGrant.linkedCash} + ${slice.linked}::numeric`,
  };
}

type LiveGrant = Pick<
  PromoGrant,
  | 'id'
  | 'grantedAmount'
  | 'bonusBalance'
  | 'unlinkedCash'
  | 'linkedCash'
  | 'wageringRequired'
  | 'wageringProgress'
  | 'terms'
  | 'expiresAt'
  | 'createdAt'
>;

type GrantSpend = Omit<FundSplit, 'free'>;

const EMPTY_GRANT_SPEND: GrantSpend = {
  unlinked: MONEY_ZERO,
  linked: MONEY_ZERO,
  bonus: MONEY_ZERO,
};

const EMPTY_COUNTERS = { unlinked: MONEY_ZERO, linked: MONEY_ZERO };

const GRANT_SPEND_ORDER = ['unlinked', 'linked', 'bonus'] as const;

function planGrant(grant: LiveGrant, args: BonusWagerArgs, realOnly: boolean) {
  const excluded = grant.terms.excludedProducts?.includes(args.context.product) === true;
  const settings = grant.terms.funds ?? DEFAULT_FUND_SETTINGS;
  const mode = grant.terms.contributionMode ?? 'flat';
  const contribution = effectiveContribution({
    rows: grant.terms.weights,
    context: args.context,
    mode,
    referenceEdge: grant.terms.referenceEdge,
  });
  const percent = realOnly ? MONEY_ZERO : contribution.effectivePercent;
  const cls = betClass(args.context, percent);
  const fundRules = realOnly ? DEFAULT_FUND_SETTINGS : settings;
  const allowed = allowedBuckets(fundRules, cls, realOnly || excluded);
  const unrestricted = allowedBuckets(DEFAULT_FUND_SETTINGS, cls, realOnly || excluded);
  const { rtp } = args.context;
  const wagerInputs: StakeWagerInputs = {
    mode,
    rtp: rtp !== undefined && isWagerRtp(rtp) ? rtp : null,
    categoryPercent: contribution.categoryPercent,
    referenceEdge: contribution.referenceEdge,
    effectivePercent: percent,
    profileVersion: grant.terms.weightProfileVersion ?? null,
    betClass: cls,
  };
  return {
    grant,
    settings,
    allowed,
    classRestricted: allowed.size < unrestricted.size,
    percent,
    wagerInputs,
  };
}

function sumOf(a: string, b: string): string {
  if (moneyCompare(a, MONEY_ZERO) === 0) {
    return b;
  }
  if (moneyCompare(b, MONEY_ZERO) === 0) {
    return a;
  }
  return moneyAdd(a, b);
}

export function strictestMaxBet(
  grants: readonly LiveGrant[],
  product: BonusWagerArgs['context']['product'],
): string | null {
  return grants.reduce<string | null>((strictest, { terms }) => {
    const { maxBet, maxBetExemptProducts } = terms;
    if (maxBet === null || maxBet === undefined || maxBetExemptProducts?.includes(product)) {
      return strictest;
    }
    return strictest === null || moneyCompare(maxBet, strictest) < 0 ? maxBet : strictest;
  }, null);
}

export function splitAcrossGrants(args: {
  stake: string;
  free: string;
  grants: readonly { available: GrantSpend; allowed: ReadonlySet<FundBucket> }[];
  order: BonusFreeFundsOrder;
}): { free: string; grants: GrantSpend[] } | null {
  let remaining = args.stake;
  const take = (available: string) => {
    const taken = moneyCompare(remaining, available) <= 0 ? remaining : available;
    if (!isPositive(taken)) {
      return MONEY_ZERO;
    }
    remaining = moneySubtract(remaining, taken);
    return taken;
  };
  const fromFree = args.order === 'first' ? take(args.free) : MONEY_ZERO;
  const grants = args.grants.map(({ available, allowed }) => {
    const spend: GrantSpend = { ...EMPTY_GRANT_SPEND };
    for (const bucket of GRANT_SPEND_ORDER) {
      if (allowed.has(bucket)) {
        spend[bucket] = take(available[bucket]);
      }
    }
    return spend;
  });
  const free = args.order === 'first' ? fromFree : take(args.free);
  return isPositive(remaining) ? null : { free, grants };
}
