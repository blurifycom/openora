import {
  DrizzleService,
  createLogger,
  pageToOffset,
  moneyToNumber,
  mapConcurrent,
  type DrizzleDb,
  type DrizzleTx,
} from '@openora/core/server';
import { and, eq, or, gt, gte, lte, isNull, asc, desc, sql, type SQL } from 'drizzle-orm';
import {
  RgRateUnavailableError,
  periodWindow,
  type AdminUserDirectory,
  type LimitType,
  type LimitPeriod,
  type RgLimitLedgerPort,
  type User,
} from '@openora/core/contracts';
import { userLimit, rgFlag, rgExclusion, type UserLimit } from '../schema/index.js';
import { requireLimitCurrency, RgLimitCurrencyUnresolvedError } from './rg.service.js';
import { readSessionClocks, sessionLimitHolders } from './rg-limits-publisher.service.js';
import type { RgFlagListItem, ListRgFlagsInput, RgFlagDetail } from '../contract/index.js';
import { isAtThreshold, limitTypeVerdict, thresholdPct, type LimitReading } from './rg-eval.js';

const logger = createLogger('compliance-rg-monitoring');

export const SPORTSBOOK_RG_EVAL_TOPICS = [
  'sportsbook.bet.placed',
  'sportsbook.bet.cancelled',
  'sportsbook.bet.settled',
  'sportsbook.bet.reopened',
  'sportsbook.debt.changed',
] as const;
export const RG_EVAL_TRIGGERS = [
  'wallet.deposit.completed',
  'gaming.round.ended',
  'rg.exclusion.login_blocked',
  'rg.limit.set',
  ...SPORTSBOOK_RG_EVAL_TOPICS,
] as const;
export type RgEvalTrigger = (typeof RG_EVAL_TRIGGERS)[number];

const SWEEP_CONCURRENCY = 10;
const SWEEP_PAGE_SIZE = 1000;

type MoneyLimit = UserLimit & { amount: string };

function isMoneyLimit(limit: UserLimit): limit is MoneyLimit {
  return limit.period !== 'session' && limit.type !== 'session' && limit.amount !== null;
}

export type RgMonitoringDeps = {
  drizzle: DrizzleService;
  directory?: AdminUserDirectory | null;
  ledger: Pick<RgLimitLedgerPort, 'spendFor'>;
};

export class RgMonitoringService {
  private readonly drizzle: DrizzleService;
  private readonly directory: AdminUserDirectory | null;
  private readonly ledger: Pick<RgLimitLedgerPort, 'spendFor'>;

  constructor(deps: RgMonitoringDeps) {
    this.drizzle = deps.drizzle;
    this.directory = deps.directory ?? null;
    this.ledger = deps.ledger;
  }

  async evaluateUser(userId: User['id'], trigger: RgEvalTrigger) {
    const now = new Date();
    if (trigger === 'rg.exclusion.login_blocked') {
      const active = await this.drizzle.db
        .select({ kind: rgExclusion.kind })
        .from(rgExclusion)
        .where(
          and(
            eq(rgExclusion.userId, userId),
            eq(rgExclusion.status, 'active'),
            or(eq(rgExclusion.kind, 'self_exclusion'), gt(rgExclusion.expiresAt, now)),
          ),
        );
      const kind = active.some((e) => e.kind === 'self_exclusion')
        ? 'self_exclusion'
        : (active[0]?.kind ?? null);
      await this.raiseFlag(userId, 'self_excluded_login', null, { trigger, kind });
      return;
    }
    const [limits, flagged] = await Promise.all([
      this.drizzle.db
        .select()
        .from(userLimit)
        .where(eq(userLimit.userId, userId))
        .orderBy(userLimit.type, userLimit.period, userLimit.currency),
      this.drizzle.db
        .select({ limitType: rgFlag.limitType })
        .from(rgFlag)
        .where(
          and(
            eq(rgFlag.userId, userId),
            eq(rgFlag.flagType, 'limit_threshold'),
            eq(rgFlag.status, 'active'),
          ),
        ),
    ]);

    const readingsByType = new Map<string, LimitReading[]>(
      flagged.flatMap((f) => (f.limitType === null ? [] : [[f.limitType, []]])),
    );
    for (const limit of limits.filter(isMoneyLimit)) {
      const reading = await this.readLimit({ userId, limit, now });
      readingsByType.set(limit.type, [...(readingsByType.get(limit.type) ?? []), reading]);
    }

    for (const [limitType, readings] of readingsByType) {
      const verdict = limitTypeVerdict(readings);
      if (verdict.kind === 'raise') {
        await this.raiseFlag(userId, 'limit_threshold', limitType, verdict.detail);
      } else if (verdict.kind === 'clear') {
        await this.clearFlag(userId, 'limit_threshold', limitType);
      }
    }
  }

  private async readLimit({
    userId,
    limit,
    now,
  }: {
    userId: User['id'];
    limit: MoneyLimit;
    now: Date;
  }): Promise<LimitReading> {
    const { from } = periodWindow(limit.period, now);
    try {
      const currency = requireLimitCurrency(limit).currency;
      const actual = await this.spendFor(
        this.drizzle.db,
        userId,
        limit.type,
        limit.period,
        from,
        currency,
      );
      return {
        kind: 'read',
        detail: {
          actual,
          limit: limit.amount,
          period: limit.period,
          pct: thresholdPct(moneyToNumber(actual), moneyToNumber(limit.amount)),
          currency,
        },
      };
    } catch (err) {
      if (
        !(err instanceof RgRateUnavailableError) &&
        !(err instanceof RgLimitCurrencyUnresolvedError)
      ) {
        throw err;
      }
      logger.warn(
        { err, userId, limitType: limit.type },
        'RG flag evaluation skipped: rate or currency missing',
      );
      return { kind: 'unknown' };
    }
  }

  async sweep() {
    const now = new Date();
    let after: User['id'] | null = null;
    for (;;) {
      const holders = await sessionLimitHolders(this.drizzle.db, {
        after,
        limit: SWEEP_PAGE_SIZE,
      });
      const clocks = await readSessionClocks(
        this.drizzle.db,
        holders.map((row) => row.userId),
      );
      await mapConcurrent(clocks, SWEEP_CONCURRENCY, ({ userId, minutes, startedAt }) => {
        const elapsedMinutes = startedAt ? (now.getTime() - Date.parse(startedAt)) / 60000 : 0;

        if (startedAt && isAtThreshold(elapsedMinutes, minutes)) {
          return this.raiseFlag(userId, 'session_time', null, {
            sessionMinutes: elapsedMinutes,
            limitMinutes: minutes,
            pct: thresholdPct(elapsedMinutes, minutes),
          });
        }
        return this.clearFlag(userId, 'session_time', null);
      });
      if (holders.length < SWEEP_PAGE_SIZE) {
        return;
      }
      after = holders.at(-1)?.userId ?? null;
    }
  }

  async listFlags(filters: ListRgFlagsInput) {
    const db = this.drizzle.db;
    const { page, limit, flagType, limitType, status, fromDate, toDate, sortBy, sortOrder } =
      filters;
    const offset = pageToOffset(page, limit);
    const dir = (sortOrder ?? 'desc') === 'asc' ? asc : desc;
    const RG_SORT_COLS = {
      flaggedAt: rgFlag.flaggedAt,
      limitType: rgFlag.limitType,
      flagType: rgFlag.flagType,
      status: rgFlag.status,
      clearedAt: rgFlag.clearedAt,
      userId: rgFlag.userId,
    } as const;

    const conditions: SQL[] = [];
    if (flagType) {
      conditions.push(eq(rgFlag.flagType, flagType));
    }
    if (limitType) {
      conditions.push(eq(rgFlag.limitType, limitType));
    }
    if (status) {
      conditions.push(eq(rgFlag.status, status));
    }
    if (fromDate) {
      conditions.push(gte(rgFlag.flaggedAt, new Date(fromDate)));
    }
    if (toDate) {
      conditions.push(lte(rgFlag.flaggedAt, new Date(toDate)));
    }
    const where = conditions.length > 0 ? and(...conditions) : undefined;

    const [rows, countResult] = await Promise.all([
      db
        .select()
        .from(rgFlag)
        .where(where)
        .orderBy(dir(RG_SORT_COLS[sortBy ?? 'flaggedAt']), desc(rgFlag.id))
        .limit(limit)
        .offset(offset),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(rgFlag)
        .where(where),
    ]);

    const summaries = this.directory
      ? await this.directory.lookupPlayers(rows.map((r) => r.userId))
      : [];
    const byId = new Map(summaries.map((s) => [s.userId, s]));

    const items: RgFlagListItem[] = rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      username: byId.get(r.userId)?.username ?? null,
      email: byId.get(r.userId)?.email ?? null,
      flagType: r.flagType,
      limitType: r.limitType,
      detail: r.detail,
      status: r.status,
      flaggedAt: r.flaggedAt.toISOString(),
      clearedAt: r.clearedAt ? r.clearedAt.toISOString() : null,
    }));

    return { items, total: countResult[0]?.count ?? 0, page, limit };
  }

  spendFor(
    db: DrizzleDb | DrizzleTx,
    userId: User['id'],
    type: LimitType,
    period: LimitPeriod,
    from: Date,
    limitCurrency: string,
  ): Promise<string> {
    return this.ledger.spendFor(db, userId, type, period, from, limitCurrency);
  }

  private async raiseFlag(
    userId: User['id'],
    flagType: (typeof rgFlag.$inferSelect)['flagType'],
    limitType: string | null,
    detail: RgFlagDetail,
  ): Promise<void> {
    const [existing] = await this.drizzle.db
      .select({ id: rgFlag.id })
      .from(rgFlag)
      .where(
        and(
          eq(rgFlag.userId, userId),
          eq(rgFlag.flagType, flagType),
          eq(rgFlag.status, 'active'),
          limitType === null ? isNull(rgFlag.limitType) : eq(rgFlag.limitType, limitType),
        ),
      )
      .limit(1);

    if (existing) {
      await this.drizzle.db.update(rgFlag).set({ detail }).where(eq(rgFlag.id, existing.id));
      return;
    }
    await this.drizzle.db.insert(rgFlag).values({ userId, flagType, limitType, detail });
  }

  private async clearFlag(
    userId: User['id'],
    flagType: (typeof rgFlag.$inferSelect)['flagType'],
    limitType: string | null,
  ): Promise<void> {
    await this.drizzle.db
      .update(rgFlag)
      .set({ status: 'cleared', clearedAt: new Date() })
      .where(
        and(
          eq(rgFlag.userId, userId),
          eq(rgFlag.flagType, flagType),
          eq(rgFlag.status, 'active'),
          limitType === null ? isNull(rgFlag.limitType) : eq(rgFlag.limitType, limitType),
        ),
      );
  }
}
