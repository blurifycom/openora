import { eq, sql, inArray, and, lt } from 'drizzle-orm';
import { type RgLimitsSnapshot, RgLimitsSnapshotSchema, type User } from '@openora/core/contracts';
import { type DrizzleTx, withAdvisoryXactLocks, foldAsync } from '@openora/core/server';
import { ledgerUserLimitVersion, ledgerUserLimit, ledgerSessionLimit } from '../../schema/index.js';
import type { ProjectionComparison } from '../ledger-play-eligibility/reconcile-eligibility.js';
import { beat } from '../shared/assert-fresh.js';
import { type RgLimitsDeps, rgLimitsLogger } from './deps.js';
import type { RgLimitRow } from './ledger-rg-limits.types.js';
import {
  replaceProjection,
  projectionKey,
  slotsOf,
  sameRows,
  rowsOf,
} from './replace-projection.js';
import { sameSession, sessionOf } from './session-refusal-of.js';

export function beatRgLimits(deps: RgLimitsDeps): Promise<void> {
  return beat(deps.drizzle.db, 'rg_limits');
}

export async function writeRgLimits(snapshot: RgLimitsSnapshot, tx: unknown): Promise<void> {
  const db = tx as DrizzleTx;
  const parsed = RgLimitsSnapshotSchema.parse(snapshot);
  const [held] = await db
    .select({ version: ledgerUserLimitVersion.version })
    .from(ledgerUserLimitVersion)
    .where(eq(ledgerUserLimitVersion.userId, parsed.userId))
    .for('update');
  if (held && held.version > parsed.version) {
    rgLimitsLogger.error(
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

export async function writeRgLimitsFromRemote(
  snapshot: RgLimitsSnapshot,
  tx: unknown,
): Promise<void> {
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

function newestPerUser(snapshots: readonly RgLimitsSnapshot[]): Map<User['id'], RgLimitsSnapshot> {
  const newest = new Map<User['id'], RgLimitsSnapshot>();
  for (const candidate of snapshots) {
    const parsed = RgLimitsSnapshotSchema.safeParse(candidate);
    if (!parsed.success) {
      rgLimitsLogger.error({ issues: parsed.error.issues }, 'invalid rg limits snapshot skipped');
      continue;
    }
    const snapshot = parsed.data;
    if ((newest.get(snapshot.userId)?.version ?? -1) < snapshot.version) {
      newest.set(snapshot.userId, snapshot);
    }
  }
  return newest;
}

async function heldRgLimits(deps: RgLimitsDeps, userIds: User['id'][]) {
  const db = deps.drizzle.db;
  const [versions, rows, sessions] = await Promise.all([
    db.select().from(ledgerUserLimitVersion).where(inArray(ledgerUserLimitVersion.userId, userIds)),
    db.select().from(ledgerUserLimit).where(inArray(ledgerUserLimit.userId, userIds)),
    db.select().from(ledgerSessionLimit).where(inArray(ledgerSessionLimit.userId, userIds)),
  ]);
  const sessionOfUser = new Map(sessions.map((row) => [row.userId, row]));
  const rowsOfUser = new Map<User['id'], RgLimitRow[]>();
  for (const row of rows) {
    rowsOfUser.set(row.userId, [...(rowsOfUser.get(row.userId) ?? []), row]);
  }
  return {
    versionOf: new Map(versions.map((row) => [row.userId, row.version])),
    rowsOf: (userId: User['id']) => rowsOfUser.get(userId) ?? [],
    sessionOf: (userId: User['id']) => sessionOfUser.get(userId) ?? null,
  };
}

export async function reconcileRgLimits(
  deps: RgLimitsDeps,
  snapshots: readonly RgLimitsSnapshot[],
): Promise<number> {
  const newest = newestPerUser(snapshots);
  if (newest.size === 0) {
    return 0;
  }
  const { versionOf } = await heldRgLimits(deps, [...newest.keys()]);
  const newer = [...newest.values()].filter(
    (snapshot) => (versionOf.get(snapshot.userId) ?? -1) < snapshot.version,
  );

  return foldAsync(newer, {
    seed: 0,
    step: async (written, snapshot) =>
      written + ((await applyNewerRgLimits(deps, snapshot)) ? 1 : 0),
  });
}

function applyNewerRgLimits(deps: RgLimitsDeps, snapshot: RgLimitsSnapshot): Promise<boolean> {
  return deps.drizzle.db.transaction((tx) =>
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
}

export async function driftedRgLimits(
  deps: RgLimitsDeps,
  snapshots: readonly RgLimitsSnapshot[],
): Promise<User['id'][]> {
  return (await standingRgLimits(deps, snapshots))
    .filter((user) => user.held !== user.wanted || !user.sameRows)
    .map((user) => user.userId);
}

export async function compareRgLimits(
  deps: RgLimitsDeps,
  snapshots: readonly RgLimitsSnapshot[],
): Promise<ProjectionComparison> {
  const standing = await standingRgLimits(deps, snapshots);
  const ids = (users: typeof standing) => users.map((user) => user.userId);
  return {
    behind: ids(standing.filter((user) => user.held < user.wanted)),
    differing: ids(standing.filter((user) => user.held === user.wanted && !user.sameRows)),
    ahead: ids(standing.filter((user) => user.held > user.wanted && !user.sameRows)),
  };
}

async function standingRgLimits(deps: RgLimitsDeps, snapshots: readonly RgLimitsSnapshot[]) {
  const newest = [...newestPerUser(snapshots).values()];
  if (newest.length === 0) {
    return [];
  }
  const {
    versionOf,
    rowsOf: heldRowsOf,
    sessionOf: heldSessionOf,
  } = await heldRgLimits(
    deps,
    newest.map((s) => s.userId),
  );
  return newest.map((snapshot) => ({
    userId: snapshot.userId,
    held: versionOf.get(snapshot.userId) ?? 0,
    wanted: snapshot.version,
    sameRows:
      sameRows(heldRowsOf(snapshot.userId), rowsOf(snapshot)) &&
      sameSession(heldSessionOf(snapshot.userId), sessionOf(snapshot)),
  }));
}
