import {
  type SQLWrapper,
  sql,
  and,
  asc,
  count,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
} from 'drizzle-orm';
import {
  createLogger,
  withAdvisoryXactLock,
  type DrizzleDb,
  type DrizzleTx,
  type EventBus,
} from '@openora/core/server';
import {
  PROJECTION_REPAIR_REQUEST_MAX_USERS,
  GATED_LIMIT_PERIODS,
  GATED_LIMIT_TYPES,
  RgLimitsSnapshotSchema,
  type RgLimitLedgerPort,
  type RgLimitsSnapshot,
  type User,
} from '@openora/core/contracts';
import { session } from '@openora/core/pam/schema/identity';
import { rgLimitVersion, userLimit } from '../schema/index.js';

const log = createLogger('compliance:rg-limits');

const versionLockKey = (userId: User['id']) => `rg-limit-version:${userId}`;

type Db = DrizzleDb | DrizzleTx;
type Page = { after: User['id'] | null; limit: number };
type ProjectedLimit = RgLimitsSnapshot['limits'][number];
const LimitSchema = RgLimitsSnapshotSchema.shape.limits.element;
const SessionSchema = RgLimitsSnapshotSchema.shape.session.unwrap().unwrap();

async function readLimits(db: Db, userIds: readonly User['id'][]) {
  return db
    .select({
      userId: userLimit.userId,
      limitId: userLimit.id,
      type: userLimit.type,
      period: userLimit.period,
      amount: userLimit.amount,
      currency: userLimit.currency,
      changedAt: userLimit.updatedAt,
    })
    .from(userLimit)
    .where(
      and(
        inArray(userLimit.userId, [...userIds]),
        inArray(userLimit.type, GATED_LIMIT_TYPES),
        inArray(userLimit.period, GATED_LIMIT_PERIODS),
        isNotNull(userLimit.amount),
      ),
    );
}

type LimitRow = Awaited<ReturnType<typeof readLimits>>[number];
type ProjectedSession = NonNullable<RgLimitsSnapshot['session']>;
type SessionRow = ProjectedSession & { userId: User['id'] };

const sessionLimitRow = sql`${userLimit.type} = 'session' and ${userLimit.period} = 'session'
  and ${userLimit.minutes} is not null`;

export function sessionLimitHolders(db: Db, { after, limit }: Page) {
  return db
    .selectDistinct({ userId: userLimit.userId })
    .from(userLimit)
    .where(and(sessionLimitRow, after === null ? undefined : gt(userLimit.userId, after)))
    .orderBy(asc(userLimit.userId))
    .limit(limit);
}

export async function readSessionClocks(
  db: Db,
  userIds: readonly User['id'][],
): Promise<SessionRow[]> {
  if (userIds.length === 0) {
    return [];
  }
  const rows = await db
    .selectDistinctOn([userLimit.userId], {
      userId: userLimit.userId,
      limitId: userLimit.id,
      minutes: userLimit.minutes,
      startedAt: rgLimitVersion.sessionStartedAt,
      endsAt: rgLimitVersion.sessionEndsAt,
    })
    .from(userLimit)
    .leftJoin(rgLimitVersion, eq(rgLimitVersion.userId, userLimit.userId))
    .where(and(inArray(userLimit.userId, [...userIds]), sessionLimitRow))
    .orderBy(userLimit.userId, asc(userLimit.minutes), asc(userLimit.id));
  return rows.flatMap(({ userId, limitId, minutes, startedAt, endsAt }) =>
    minutes === null
      ? []
      : [
          {
            userId,
            limitId,
            minutes,
            startedAt: startedAt?.toISOString() ?? null,
            endsAt: endsAt?.toISOString() ?? null,
          },
        ],
  );
}

const sessionLimitHeld = (userId: User['id'] | SQLWrapper) => sql`exists (
  select 1 from ${userLimit} where ${userLimit.userId} = ${userId} and ${sessionLimitRow})`;

const activeSessionsOf = (userId: User['id'] | SQLWrapper) => sql`from ${session}
  where ${session.userId} = ${userId} and ${session.expiresAt} > now()`;

const activeSignInOf = (userId: User['id'] | SQLWrapper) => sql<Date | null>`(
  select max(${session.createdAt}) ${activeSessionsOf(userId)} and ${sessionLimitHeld(userId)})`;

const activeUntilOf = (userId: User['id'] | SQLWrapper) => sql<Date | null>`(
  select max(${session.expiresAt}) ${activeSessionsOf(userId)} and ${sessionLimitHeld(userId)})`;

function projectedSession({ userId, ...row }: SessionRow): ProjectedSession {
  const parsed = SessionSchema.safeParse(row);
  if (parsed.success) {
    return parsed.data;
  }
  log.error(
    { userId, limitId: row.limitId, issues: parsed.error.issues },
    'session user_limit row fails the snapshot contract; projected as refusing every bet',
  );
  return SessionSchema.parse({ limitId: row.limitId, minutes: 1, startedAt: null });
}

export function projectedLimit(row: LimitRow): ProjectedLimit {
  const limit = {
    limitId: row.limitId,
    type: row.type,
    period: row.period,
    amount: row.amount,
    currency: row.currency,
    changedAt: row.changedAt.toISOString(),
  };
  const parsed = LimitSchema.safeParse(limit);
  if (parsed.success) {
    return parsed.data;
  }
  log.error(
    { userId: row.userId, limitId: row.limitId, issues: parsed.error.issues },
    'user_limit row fails the snapshot contract; projected as refusing every move',
  );
  return LimitSchema.parse({ ...limit, amount: '0', currency: null });
}

function snapshotOf({
  userId,
  version,
  rows,
  sessionRow,
}: {
  userId: User['id'];
  version: number;
  rows: readonly LimitRow[];
  sessionRow: SessionRow | undefined;
}) {
  return {
    userId,
    version,
    limits: rows.map(projectedLimit),
    session: sessionRow ? projectedSession(sessionRow) : null,
  } satisfies RgLimitsSnapshot;
}

export class RgLimitsPublisher {
  constructor(
    private readonly ledger: Pick<RgLimitLedgerPort, 'write' | 'remote'>,
    private readonly events: Pick<EventBus, 'emitInTransaction'> | null,
  ) {}

  async publish(
    tx: DrizzleTx,
    userId: User['id'],
    options: { loosening?: boolean } = {},
  ): Promise<void> {
    await withAdvisoryXactLock(tx, versionLockKey(userId), () =>
      this.publishLocked(tx, userId, options),
    );
  }

  private async publishLocked(
    tx: DrizzleTx,
    userId: User['id'],
    { loosening = false }: { loosening?: boolean },
  ): Promise<void> {
    await tx
      .insert(rgLimitVersion)
      .values({ userId, version: 1 })
      .onConflictDoUpdate({
        target: rgLimitVersion.userId,
        set: { version: sql`${rgLimitVersion.version} + 1` },
      });
    const [bumped] = await tx
      .update(rgLimitVersion)
      .set({ sessionStartedAt: activeSignInOf(userId), sessionEndsAt: activeUntilOf(userId) })
      .where(eq(rgLimitVersion.userId, userId))
      .returning({ version: rgLimitVersion.version });
    if (!bumped) {
      throw new Error(`rg_limit_version upsert returned no row for ${userId}`);
    }
    const [sessionRow] = await readSessionClocks(tx, [userId]);
    const snapshot = snapshotOf({
      userId,
      version: bumped.version,
      rows: await readLimits(tx, [userId]),
      sessionRow,
    });
    if (!loosening || !this.ledger.remote) {
      await this.ledger.write(snapshot, tx);
    }
    await this.events?.emitInTransaction(tx, 'compliance.rg_limits.changed', snapshot);
  }
}

export type BackfillRgLimitsOptions = {
  batchSize?: number;
  signal?: AbortSignal;
  changedSince?: Date;
  events?: Pick<EventBus, 'emitInTransaction'> | null;
};

async function* userBatches(
  db: DrizzleDb,
  batchSize: number,
  changedSince: Date | undefined,
): AsyncGenerator<User['id'][]> {
  if (changedSince) {
    const rows = await db
      .selectDistinct({ userId: userLimit.userId })
      .from(userLimit)
      .where(gte(userLimit.updatedAt, changedSince));
    for (let i = 0; i < rows.length; i += batchSize) {
      yield rows.slice(i, i + batchSize).map((row) => row.userId);
    }
    return;
  }
  let after: User['id'] | null = null;
  for (;;) {
    const userIds = await versionedUsers(db, after, batchSize);
    if (userIds.length === 0) {
      return;
    }
    yield userIds;
    after = userIds.at(-1) ?? null;
  }
}

async function versionedUsers(
  db: DrizzleDb,
  after: User['id'] | null,
  limit: number,
): Promise<User['id'][]> {
  const rows = await db
    .select({ userId: rgLimitVersion.userId })
    .from(rgLimitVersion)
    .where(after === null ? undefined : gt(rgLimitVersion.userId, after))
    .orderBy(asc(rgLimitVersion.userId))
    .limit(limit);
  return rows.map((row) => row.userId);
}

export async function readSnapshots(
  db: DrizzleDb,
  userIds: readonly User['id'][],
): Promise<RgLimitsSnapshot[]> {
  const { versions, rows, sessions } = await db.transaction(
    async (tx) => ({
      versions: await tx
        .select()
        .from(rgLimitVersion)
        .where(inArray(rgLimitVersion.userId, [...userIds])),
      rows: await readLimits(tx, userIds),
      sessions: await readSessionClocks(tx, userIds),
    }),
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
  const versionOf = new Map(versions.map((row) => [row.userId, row.version]));
  const rowsOf = new Map<User['id'], LimitRow[]>();
  for (const row of rows) {
    rowsOf.set(row.userId, [...(rowsOf.get(row.userId) ?? []), row]);
  }
  const sessionOf = new Map(sessions.map((row) => [row.userId, row]));
  return userIds.map((userId) =>
    snapshotOf({
      userId,
      version: versionOf.get(userId) ?? 0,
      rows: rowsOf.get(userId) ?? [],
      sessionRow: sessionOf.get(userId),
    }),
  );
}

export async function rgLimitsPage(
  db: DrizzleDb,
  after: User['id'] | null,
  limit: number,
): Promise<RgLimitsSnapshot[]> {
  return readSnapshots(db, await versionedUsers(db, after, limit));
}

export async function backfillRgLimits(
  db: DrizzleDb,
  ledger: Pick<RgLimitLedgerPort, 'write' | 'drifted'>,
  { batchSize = 500, signal, changedSince, events = null }: BackfillRgLimitsOptions = {},
): Promise<number> {
  const publisher = new RgLimitsPublisher(ledger, events);
  if (!changedSince) {
    await db.execute(sql`
      insert into ${rgLimitVersion} (user_id, version)
      select distinct ${userLimit.userId}, 0 from ${userLimit}
      on conflict do nothing
    `);
    const [unpinned] = await db
      .select({ rows: count() })
      .from(userLimit)
      .where(and(isNull(userLimit.currency), isNotNull(userLimit.amount)));
    if (unpinned && unpinned.rows > 0) {
      log.warn(
        { rows: unpinned.rows },
        'money limits without a currency refuse every move until an admin override sets one',
      );
    }
  }
  let repaired = 0;
  try {
    repaired += await republishStaleSessionStarts(db, {
      publisher,
      batchSize,
      recentOnly: changedSince !== undefined,
      signal,
    });
  } catch (err) {
    log.error({ err }, 'compliance: re-publishing stale session starts failed');
  }
  for await (const userIds of userBatches(db, batchSize, changedSince)) {
    signal?.throwIfAborted();
    repaired += await republishCounted(
      db,
      publisher,
      await ledger.drifted(await readSnapshots(db, userIds)),
    );
  }
  return repaired;
}

async function republishCounted(
  db: DrizzleDb,
  publisher: RgLimitsPublisher,
  userIds: readonly User['id'][],
): Promise<number> {
  return userIds.length - (await republishRgLimits(db, publisher, userIds)).length;
}

function recordedStarts(db: DrizzleDb, { after, limit }: Page) {
  return db
    .select({ userId: rgLimitVersion.userId })
    .from(rgLimitVersion)
    .where(
      and(
        isNotNull(rgLimitVersion.sessionStartedAt),
        after === null ? undefined : gt(rgLimitVersion.userId, after),
      ),
    )
    .orderBy(asc(rgLimitVersion.userId))
    .limit(limit);
}

function unstartedSignedIn(db: DrizzleDb, { after, limit }: Page) {
  return db
    .selectDistinct({ userId: userLimit.userId })
    .from(userLimit)
    .leftJoin(rgLimitVersion, eq(rgLimitVersion.userId, userLimit.userId))
    .where(
      and(
        sessionLimitRow,
        isNull(rgLimitVersion.sessionStartedAt),
        sql`exists (select 1 ${activeSessionsOf(userLimit.userId)})`,
        after === null ? undefined : gt(userLimit.userId, after),
      ),
    )
    .orderBy(asc(userLimit.userId))
    .limit(limit);
}

const SESSION_END_RENEWAL_WINDOW = sql`interval '1 day'`;

const endMovedSql = (recorded: SQLWrapper, active: SQLWrapper) => sql`(
  ${recorded} is distinct from ${active} and (
    ${active} is null or ${recorded} is null or ${recorded} > ${active}
    or ${recorded} < now() + ${SESSION_END_RENEWAL_WINDOW}))`;

function staleSessionStarts(
  db: DrizzleDb,
  candidatePage: typeof sessionLimitHolders | typeof recordedStarts | typeof unstartedSignedIn,
  page: Page,
) {
  const candidates = candidatePage(db, page).as('candidates');
  return db
    .select({
      userId: candidates.userId,
      stale: sql<boolean>`${rgLimitVersion.sessionStartedAt} is distinct from ${activeSignInOf(candidates.userId)}
        or ${endMovedSql(rgLimitVersion.sessionEndsAt, activeUntilOf(candidates.userId))}`,
    })
    .from(candidates)
    .leftJoin(rgLimitVersion, eq(rgLimitVersion.userId, candidates.userId))
    .orderBy(asc(candidates.userId));
}

async function republishStaleSessionStarts(
  db: DrizzleDb,
  {
    publisher,
    batchSize,
    recentOnly,
    signal,
  }: {
    publisher: RgLimitsPublisher;
    batchSize: number;
    recentOnly: boolean;
    signal: AbortSignal | undefined;
  },
): Promise<number> {
  const sources = recentOnly ? [recordedStarts, unstartedSignedIn] : [sessionLimitHolders];
  let republished = 0;
  for (const source of sources) {
    let after: User['id'] | null = null;
    for (;;) {
      signal?.throwIfAborted();
      const rows = await staleSessionStarts(db, source, { after, limit: batchSize });
      republished += await republishCounted(
        db,
        publisher,
        rows.filter((row) => row.stale).map((row) => row.userId),
      );
      if (rows.length < batchSize) {
        break;
      }
      after = rows.at(-1)?.userId ?? null;
    }
  }
  return republished;
}

export async function republishSessionLimit(
  tx: DrizzleTx,
  publisher: Pick<RgLimitsPublisher, 'publish'>,
  userId: User['id'],
): Promise<void> {
  await withAdvisoryXactLock(tx, versionLockKey(userId), async () => {
    const [row] = await tx
      .select({ id: userLimit.id })
      .from(userLimit)
      .where(and(eq(userLimit.userId, userId), sessionLimitRow))
      .limit(1);
    if (row) {
      await publisher.publish(tx, userId);
    }
  });
}

export async function stopSessionLimitClock(
  tx: DrizzleTx,
  publisher: Pick<RgLimitsPublisher, 'publish'>,
  events: Pick<EventBus, 'emitInTransaction'>,
  userId: User['id'],
): Promise<void> {
  try {
    await tx.transaction((savepoint) => republishSessionLimit(savepoint, publisher, userId));
  } catch (err) {
    log.error({ err, userId }, 'compliance: session limit re-publish failed, repair requested');
    await events.emitInTransaction(tx, 'compliance.rg_limits.repair_requested', {
      userIds: [userId],
    });
  }
}

export async function republishRgLimits(
  db: Pick<DrizzleDb, 'transaction'>,
  publisher: Pick<RgLimitsPublisher, 'publish'>,
  userIds: readonly User['id'][],
): Promise<User['id'][]> {
  const failed: User['id'][] = [];
  for (const userId of userIds) {
    try {
      await db.transaction((tx) => publisher.publish(tx, userId));
    } catch (err) {
      log.error({ err, userId }, 'compliance: re-publishing limits failed');
      failed.push(userId);
    }
  }
  return failed;
}

export async function requestRgLimitsRepair(
  db: Pick<DrizzleDb, 'transaction'>,
  events: Pick<EventBus, 'emitInTransaction'>,
  userIds: readonly User['id'][],
): Promise<User['id'][]> {
  const failed: User['id'][] = [];
  for (let from = 0; from < userIds.length; from += PROJECTION_REPAIR_REQUEST_MAX_USERS) {
    const batch = userIds.slice(from, from + PROJECTION_REPAIR_REQUEST_MAX_USERS);
    try {
      await db.transaction((tx) =>
        events.emitInTransaction(tx, 'compliance.rg_limits.repair_requested', { userIds: batch }),
      );
    } catch (err) {
      log.error({ err, players: batch.length }, 'compliance: requesting a limits repair failed');
      failed.push(...batch);
    }
  }
  return failed;
}
