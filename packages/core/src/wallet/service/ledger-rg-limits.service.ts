import {
  createLogger,
  moneyAdd,
  moneyCompare,
  withAdvisoryXactLocks,
  type DrizzleDb,
  type DrizzleService,
  type DrizzleTx,
} from '@openora/core/server';
import {
  RgLimitsSnapshotSchema,
  RgRateUnavailableError,
  limitSlotKey,
  periodWindow,
  type ExchangeRateReader,
  type LimitPeriod,
  type LimitType,
  type RgLimitDecision,
  type RgLimitLedgerPort,
  type RgLimitsPort,
  type RgLimitsSnapshot,
  type User,
} from '@openora/core/contracts';
import { and, asc, desc, eq, gte, inArray, lt, ne, notInArray, sql } from 'drizzle-orm';
import {
  assertFresh,
  beat,
  databaseClock,
  lateAlertClock,
  type ProjectionFreshness,
} from './ledger-projection-heartbeat.service.js';
import {
  LOSS_LEGS,
  WAGER_LEGS,
  ledgerSessionLimit,
  ledgerUserLimit,
  ledgerUserLimitVersion,
  wallet,
  walletTransaction,
  type PlayLeg,
} from '../schema/index.js';
import type { ProjectionComparison } from './ledger-play-eligibility.service.js';
import { depositedAt } from './wallet.service.js';

const log = createLogger('wallet:rg-limits');

type Db = DrizzleDb | DrizzleTx;
type GatedType = RgLimitsSnapshot['limits'][number]['type'];
type LimitRow = typeof ledgerUserLimit.$inferSelect;
type SessionRow = typeof ledgerSessionLimit.$inferSelect;
type Refusal = Extract<RgLimitDecision, { allowed: false }>;

const MINUTE_MS = 60_000;

function rowsOf(snapshot: RgLimitsSnapshot): LimitRow[] {
  return snapshot.limits.map((limit) => ({
    limitId: limit.limitId,
    userId: snapshot.userId,
    type: limit.type,
    period: limit.period,
    amount: limit.amount,
    currency: limit.currency,
    changedAt: new Date(limit.changedAt),
  }));
}

function sessionOf(snapshot: RgLimitsSnapshot): SessionRow | null | undefined {
  const { session } = snapshot;
  if (!session) {
    return session;
  }
  return {
    userId: snapshot.userId,
    limitId: session.limitId,
    minutes: session.minutes,
    startedAt: session.startedAt === null ? null : new Date(session.startedAt),
    endsAt: session.endsAt ? new Date(session.endsAt) : null,
  };
}

const projectionKey = (userId: User['id']) => `rg-limit-projection:${userId}`;
const sessionSlotKey = (userId: User['id']) => limitSlotKey(userId, 'session', 'session');

const slotsOf = (snapshot: RgLimitsSnapshot) => [
  ...new Set([
    ...snapshot.limits.map((limit) => limitSlotKey(snapshot.userId, limit.type, limit.period)),
    ...(snapshot.session ? [sessionSlotKey(snapshot.userId)] : []),
  ]),
];

function sameSession(held: SessionRow | null, wanted: SessionRow | null | undefined): boolean {
  if (wanted === undefined) {
    return true;
  }
  if (held === null || wanted === null) {
    return held === wanted;
  }
  return (
    held.limitId === wanted.limitId &&
    held.minutes === wanted.minutes &&
    (held.startedAt?.getTime() ?? null) === (wanted.startedAt?.getTime() ?? null) &&
    (held.endsAt?.getTime() ?? null) === (wanted.endsAt?.getTime() ?? null)
  );
}

function elapsedMinutes(row: SessionRow, now: Date): number {
  if (row.startedAt === null || (row.endsAt !== null && row.endsAt <= now)) {
    return row.minutes;
  }
  return Math.floor((now.getTime() - row.startedAt.getTime()) / MINUTE_MS);
}

function sessionRefusalOf(row: SessionRow, now: Date): Refusal | null {
  const elapsed = elapsedMinutes(row, now);
  if (elapsed < row.minutes) {
    return null;
  }
  return {
    allowed: false,
    limitType: 'session',
    period: 'session',
    limit: String(row.minutes),
    used: String(elapsed),
    currency: null,
  };
}

async function replaceSession(db: Db, userId: User['id'], row: SessionRow | null | undefined) {
  if (row === undefined) {
    return;
  }
  if (row === null) {
    await db.delete(ledgerSessionLimit).where(eq(ledgerSessionLimit.userId, userId));
    return;
  }
  await db
    .insert(ledgerSessionLimit)
    .values(row)
    .onConflictDoUpdate({
      target: ledgerSessionLimit.userId,
      set: {
        limitId: row.limitId,
        minutes: row.minutes,
        startedAt: row.startedAt,
        endsAt: row.endsAt,
      },
    });
}

async function replaceProjection(db: Db, snapshot: RgLimitsSnapshot) {
  await replaceRows(db, snapshot.userId, rowsOf(snapshot));
  await replaceSession(db, snapshot.userId, sessionOf(snapshot));
}

function sameRows(held: readonly LimitRow[], wanted: readonly LimitRow[]): boolean {
  const heldById = new Map(held.map((row) => [row.limitId, row]));
  return (
    held.length === wanted.length &&
    wanted.every((row) => {
      const current = heldById.get(row.limitId);
      return (
        current !== undefined &&
        current.type === row.type &&
        current.period === row.period &&
        moneyCompare(current.amount, row.amount) === 0 &&
        current.currency === row.currency &&
        current.changedAt.getTime() === row.changedAt.getTime()
      );
    })
  );
}

async function replaceRows(db: Db, userId: User['id'], rows: readonly LimitRow[]) {
  const ids = rows.map((row) => row.limitId);
  await db
    .delete(ledgerUserLimit)
    .where(
      and(
        eq(ledgerUserLimit.userId, userId),
        ids.length > 0 ? notInArray(ledgerUserLimit.limitId, ids) : undefined,
      ),
    );
  if (rows.length === 0) {
    return;
  }
  await db
    .insert(ledgerUserLimit)
    .values([...rows])
    .onConflictDoUpdate({
      target: ledgerUserLimit.limitId,
      set: {
        userId: sql`excluded.user_id`,
        type: sql`excluded.type`,
        period: sql`excluded.period`,
        amount: sql`excluded.amount`,
        currency: sql`excluded.currency`,
        changedAt: sql`excluded.changed_at`,
      },
      setWhere: sql`(${ledgerUserLimit.userId}, ${ledgerUserLimit.type}, ${ledgerUserLimit.period},
          ${ledgerUserLimit.amount}, ${ledgerUserLimit.currency}, ${ledgerUserLimit.changedAt})
        IS DISTINCT FROM (excluded.user_id, excluded.type, excluded.period, excluded.amount,
          excluded.currency, excluded.changed_at)`,
    });
}

export class LedgerRgLimitsService implements RgLimitsPort, RgLimitLedgerPort {
  constructor(
    private readonly drizzle: Pick<DrizzleService, 'db'>,
    private readonly rates: ExchangeRateReader | undefined,
    private readonly freshness?: ProjectionFreshness,
  ) {}

  private readonly lateAlert = lateAlertClock();

  heartbeat(): Promise<void> {
    return beat(this.drizzle.db, 'rg_limits');
  }

  async checkDeposit(
    tx: unknown,
    userId: User['id'],
    amount: string,
    currency: string,
  ): Promise<RgLimitDecision> {
    const db = tx as DrizzleTx;
    await assertFresh(db, 'rg_limits', this.freshness, this.lateAlert);
    return this.check(db, { userId, types: ['deposit'], amount, amountCurrency: currency });
  }

  async checkWager(
    tx: unknown,
    userId: User['id'],
    amount: string,
    currency: string,
  ): Promise<RgLimitDecision> {
    const db = tx as DrizzleTx;
    await assertFresh(db, 'rg_limits', this.freshness, this.lateAlert);
    return this.check(db, {
      userId,
      types: ['wager', 'loss'],
      amount,
      amountCurrency: currency,
      withSession: true,
    });
  }

  private async readSession(db: DrizzleTx, userId: User['id']): Promise<SessionRow | null> {
    const [row] = await db
      .select()
      .from(ledgerSessionLimit)
      .where(eq(ledgerSessionLimit.userId, userId));
    return row ?? null;
  }

  async referenceCurrency(tx: unknown, userId: User['id']): Promise<string | null> {
    const [row] = await (tx as DrizzleTx)
      .select({ currency: ledgerUserLimit.currency })
      .from(ledgerUserLimit)
      .where(and(eq(ledgerUserLimit.userId, userId), ne(ledgerUserLimit.type, 'loss')))
      .orderBy(sql`${ledgerUserLimit.type} = 'deposit' desc`, desc(ledgerUserLimit.changedAt))
      .limit(1);
    return row?.currency?.toUpperCase() ?? null;
  }

  private readLimits(db: DrizzleTx, userId: User['id'], types: readonly GatedType[]) {
    return db
      .select()
      .from(ledgerUserLimit)
      .where(and(eq(ledgerUserLimit.userId, userId), inArray(ledgerUserLimit.type, [...types])))
      .orderBy(asc(ledgerUserLimit.period), asc(ledgerUserLimit.limitId));
  }

  private async check(
    db: DrizzleTx,
    {
      userId,
      types,
      amount,
      amountCurrency,
      withSession = false,
    }: {
      userId: User['id'];
      types: readonly GatedType[];
      amount: string;
      amountCurrency: string;
      withSession?: boolean;
    },
  ): Promise<RgLimitDecision> {
    const scanned = await this.readLimits(db, userId, types);
    const scannedSession = withSession ? await this.readSession(db, userId) : null;
    if (scanned.length === 0 && scannedSession === null) {
      return { allowed: true };
    }
    const slots = [
      ...new Set([
        ...scanned.map((row) => limitSlotKey(userId, row.type, row.period)),
        ...(scannedSession ? [sessionSlotKey(userId)] : []),
      ]),
    ];
    const [limits, session] = await withAdvisoryXactLocks(db, slots, () =>
      withAdvisoryXactLocks(
        db,
        [projectionKey(userId)],
        async () =>
          [
            await this.readLimits(db, userId, types),
            withSession ? await this.readSession(db, userId) : null,
          ] as const,
      ),
    );
    const now = await databaseClock(db);
    const sessionRefusal = session ? sessionRefusalOf(session, now) : null;
    if (sessionRefusal) {
      return sessionRefusal;
    }
    for (const row of types.flatMap((type) => limits.filter((limit) => limit.type === type))) {
      const refusal = await this.refusalOf(db, row, amount, amountCurrency, now);
      if (refusal) {
        return refusal;
      }
    }
    return { allowed: true };
  }

  private async refusalOf(
    db: DrizzleTx,
    row: LimitRow,
    amount: string,
    amountCurrency: string,
    now: Date,
  ): Promise<Refusal | null> {
    const limit = row.amount;
    const base = { allowed: false, limitType: row.type, period: row.period, limit } as const;
    if (row.currency === null) {
      return { ...base, used: limit, currency: null };
    }
    const limitCurrency = row.currency;
    const rateUnavailable: Refusal = { ...base, used: limit, currency: limitCurrency };

    let used: string;
    try {
      used = await this.spendFor(
        db,
        row.userId,
        row.type,
        row.period,
        periodWindow(row.period, now).from,
        limitCurrency,
      );
    } catch (err) {
      if (err instanceof RgRateUnavailableError) {
        return rateUnavailable;
      }
      throw err;
    }
    const attempted =
      amountCurrency === limitCurrency
        ? amount
        : ((await this.rates?.convert(amount, amountCurrency, limitCurrency, db)) ?? null);
    if (attempted === null) {
      return rateUnavailable;
    }
    if (moneyCompare(moneyAdd(used, attempted), limit) > 0) {
      return {
        ...base,
        used: moneyCompare(used, '0') < 0 ? '0' : used,
        currency: limitCurrency,
      };
    }
    return null;
  }

  async write(snapshot: RgLimitsSnapshot, tx: unknown): Promise<void> {
    const db = tx as DrizzleTx;
    const parsed = RgLimitsSnapshotSchema.parse(snapshot);
    const [held] = await db
      .select({ version: ledgerUserLimitVersion.version })
      .from(ledgerUserLimitVersion)
      .where(eq(ledgerUserLimitVersion.userId, parsed.userId))
      .for('update');
    if (held && held.version > parsed.version) {
      log.error(
        { userId: parsed.userId, heldVersion: held.version, version: parsed.version },
        'ledger_user_limit held a version ahead of compliance; overwritten',
      );
    }
    await db
      .insert(ledgerUserLimitVersion)
      .values({ userId: parsed.userId, version: parsed.version })
      .onConflictDoUpdate({
        target: ledgerUserLimitVersion.userId,
        set: { version: sql`excluded.version`, updatedAt: sql`now()` },
      });
    await replaceProjection(db, parsed);
  }

  async writeFromRemote(snapshot: RgLimitsSnapshot, tx: unknown): Promise<void> {
    const db = tx as DrizzleTx;
    const parsed = RgLimitsSnapshotSchema.parse(snapshot);
    await withAdvisoryXactLocks(db, [projectionKey(parsed.userId)], async () => {
      const written = await db
        .insert(ledgerUserLimitVersion)
        .values({ userId: parsed.userId, version: parsed.version })
        .onConflictDoUpdate({
          target: ledgerUserLimitVersion.userId,
          set: { version: sql`excluded.version`, updatedAt: sql`now()` },
          setWhere: sql`${ledgerUserLimitVersion.version} <= excluded.version`,
        })
        .returning({ version: ledgerUserLimitVersion.version });
      if (written.length > 0) {
        await replaceProjection(db, parsed);
      }
    });
  }

  private newestPerUser(snapshots: readonly RgLimitsSnapshot[]): Map<User['id'], RgLimitsSnapshot> {
    const newest = new Map<User['id'], RgLimitsSnapshot>();
    for (const candidate of snapshots) {
      const parsed = RgLimitsSnapshotSchema.safeParse(candidate);
      if (!parsed.success) {
        log.error({ issues: parsed.error.issues }, 'invalid rg limits snapshot skipped');
        continue;
      }
      const snapshot = parsed.data;
      if ((newest.get(snapshot.userId)?.version ?? -1) < snapshot.version) {
        newest.set(snapshot.userId, snapshot);
      }
    }
    return newest;
  }

  private async held(userIds: User['id'][]) {
    const db = this.drizzle.db;
    const [versions, rows, sessions] = await Promise.all([
      db
        .select()
        .from(ledgerUserLimitVersion)
        .where(inArray(ledgerUserLimitVersion.userId, userIds)),
      db.select().from(ledgerUserLimit).where(inArray(ledgerUserLimit.userId, userIds)),
      db.select().from(ledgerSessionLimit).where(inArray(ledgerSessionLimit.userId, userIds)),
    ]);
    const sessionOfUser = new Map(sessions.map((row) => [row.userId, row]));
    const rowsOfUser = new Map<User['id'], LimitRow[]>();
    for (const row of rows) {
      rowsOfUser.set(row.userId, [...(rowsOfUser.get(row.userId) ?? []), row]);
    }
    return {
      versionOf: new Map(versions.map((row) => [row.userId, row.version])),
      rowsOf: (userId: User['id']) => rowsOfUser.get(userId) ?? [],
      sessionOf: (userId: User['id']) => sessionOfUser.get(userId) ?? null,
    };
  }

  async reconcile(snapshots: readonly RgLimitsSnapshot[]): Promise<number> {
    const newest = this.newestPerUser(snapshots);
    if (newest.size === 0) {
      return 0;
    }
    const { versionOf } = await this.held([...newest.keys()]);
    const newer = [...newest.values()].filter(
      (snapshot) => (versionOf.get(snapshot.userId) ?? -1) < snapshot.version,
    );

    let written = 0;
    for (const snapshot of newer) {
      const wrote = await this.drizzle.db.transaction((tx) =>
        withAdvisoryXactLocks(tx, slotsOf(snapshot), async () => {
          const inserted = await tx
            .insert(ledgerUserLimitVersion)
            .values({ userId: snapshot.userId, version: snapshot.version })
            .onConflictDoNothing()
            .returning({ userId: ledgerUserLimitVersion.userId });
          if (inserted.length === 0) {
            const updated = await tx
              .update(ledgerUserLimitVersion)
              .set({ version: snapshot.version, updatedAt: sql`now()` })
              .where(
                and(
                  eq(ledgerUserLimitVersion.userId, snapshot.userId),
                  lt(ledgerUserLimitVersion.version, snapshot.version),
                ),
              )
              .returning({ userId: ledgerUserLimitVersion.userId });
            if (updated.length === 0) {
              return false;
            }
          }
          await replaceProjection(tx, snapshot);
          return true;
        }),
      );
      written += wrote ? 1 : 0;
    }
    return written;
  }

  async drifted(snapshots: readonly RgLimitsSnapshot[]): Promise<User['id'][]> {
    return (await this.standing(snapshots))
      .filter((user) => user.held !== user.wanted || !user.sameRows)
      .map((user) => user.userId);
  }

  async compare(snapshots: readonly RgLimitsSnapshot[]): Promise<ProjectionComparison> {
    const standing = await this.standing(snapshots);
    const ids = (users: typeof standing) => users.map((user) => user.userId);
    return {
      behind: ids(standing.filter((user) => user.held < user.wanted)),
      differing: ids(standing.filter((user) => user.held === user.wanted && !user.sameRows)),
      ahead: ids(standing.filter((user) => user.held > user.wanted && !user.sameRows)),
    };
  }

  private async standing(snapshots: readonly RgLimitsSnapshot[]) {
    const newest = [...this.newestPerUser(snapshots).values()];
    if (newest.length === 0) {
      return [];
    }
    const {
      versionOf,
      rowsOf: heldRowsOf,
      sessionOf: heldSessionOf,
    } = await this.held(newest.map((s) => s.userId));
    return newest.map((snapshot) => ({
      userId: snapshot.userId,
      held: versionOf.get(snapshot.userId) ?? 0,
      wanted: snapshot.version,
      sameRows:
        sameRows(heldRowsOf(snapshot.userId), rowsOf(snapshot)) &&
        sameSession(heldSessionOf(snapshot.userId), sessionOf(snapshot)),
    }));
  }

  async spendFor(
    db: unknown,
    userId: User['id'],
    type: LimitType,
    period: LimitPeriod,
    from: Date,
    limitCurrency: string,
  ): Promise<string> {
    const conn = db as Db;
    const groups =
      type === 'deposit'
        ? await this.depositsByCurrency(conn, userId, from)
        : await this.playByCurrency(conn, userId, from, type === 'loss' ? LOSS_LEGS : WAGER_LEGS);
    let total = '0';
    for (const group of groups) {
      if (moneyCompare(group.total, '0') === 0) {
        continue;
      }
      if (group.currency === limitCurrency) {
        total = moneyAdd(total, group.total);
        continue;
      }
      const converted = await this.rates?.convert(group.total, group.currency, limitCurrency, conn);
      if (converted === null || converted === undefined) {
        throw new RgRateUnavailableError(type, period, group.currency, limitCurrency);
      }
      total = moneyAdd(total, converted);
    }
    return total;
  }

  private async depositsByCurrency(db: Db, userId: User['id'], from: Date) {
    return db
      .select({
        currency: walletTransaction.currency,
        total: sql<string>`coalesce(sum(${walletTransaction.amount}), 0)`,
      })
      .from(walletTransaction)
      .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
      .where(
        and(
          eq(wallet.userId, userId),
          eq(walletTransaction.type, 'deposit'),
          inArray(walletTransaction.status, ['completed', 'pending']),
          gte(depositedAt(), from),
        ),
      )
      .groupBy(walletTransaction.currency);
  }

  private async playByCurrency(db: Db, userId: User['id'], from: Date, legs: readonly PlayLeg[]) {
    const types = sql.join(
      legs.map((leg) => sql`(${leg.type}, ${leg.direction})`),
      sql`, `,
    );
    const result = await db.execute<{ currency: string; total: string }>(sql`
      with legs as (
        select t.wallet_id, t.provider_name, t.external_round_id, t.currency, t.type,
          case when t.direction = 'debit' then t.amount else -t.amount end as signed
        from ${walletTransaction} t
        join ${wallet} w on w.id = t.wallet_id
        where w.user_id = ${userId}
          and t.status = 'completed'
          and t.created_at >= ${from}
          and (t.type, t.direction) in (${types})
      ),
      rounds as (
        select wallet_id, provider_name, external_round_id, currency,
          coalesce(sum(signed) filter (where type = 'bet'), 0) as stake,
          coalesce(sum(signed) filter (where type in ('bet', 'bet_reversal')), 0) as net_stake,
          coalesce(sum(signed) filter (where type not in ('bet', 'bet_reversal')), 0) as net_win,
          coalesce(sum(signed) filter (where type = 'win_reversal'), 0) as reclaimed,
          coalesce(sum(signed) filter (where type = 'win'), 0) as paid,
          external_round_id is not null
            and count(*) filter (where type = 'bet') > 0
            and count(*) filter (where type <> 'bet') > 0 as nets
        from legs
        group by wallet_id, provider_name, external_round_id, currency
      ),
      opened_before as (
        select distinct p.wallet_id, p.provider_name, p.external_round_id
        from ${walletTransaction} p
        join ${wallet} w on w.id = p.wallet_id
        join rounds r on r.wallet_id = p.wallet_id
          and r.provider_name = p.provider_name
          and r.external_round_id = p.external_round_id
        where w.user_id = ${userId}
          and r.nets
          and p.type = 'bet'
          and p.status = 'completed'
          and p.created_at < ${from}
      )
      select r.currency,
        greatest(sum(
          case when r.nets and o.wallet_id is null then greatest(r.net_stake, 0) + r.net_win
          else r.stake + greatest(r.reclaimed + r.paid, 0) end
        ), 0) as total
      from rounds r
      left join opened_before o on o.wallet_id = r.wallet_id
        and o.provider_name = r.provider_name
        and o.external_round_id = r.external_round_id
      group by r.currency
    `);
    return result.rows;
  }
}

export function ledgerRgLimits(
  db: DrizzleService['db'],
  rates?: ExchangeRateReader,
): RgLimitLedgerPort & RgLimitsPort {
  return new LedgerRgLimitsService({ db }, rates);
}
