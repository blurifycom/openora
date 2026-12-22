import { and, inArray, isNotNull } from 'drizzle-orm';
import {
  type RgLimitsSnapshot,
  RgLimitsSnapshotSchema,
  type User,
  GATED_LIMIT_TYPES,
  GATED_LIMIT_PERIODS,
} from '@openora/core/contracts';
import { userLimit } from '../../schema/index.js';
import { rgProjectionLogger } from './deps.js';
import type { SessionRow, ProjectedSession } from './read-session-clocks.js';
import type { RgProjectionDb } from './rg-projection.types.js';

type ProjectedLimit = RgLimitsSnapshot['limits'][number];

const LimitSchema = RgLimitsSnapshotSchema.shape.limits.element;

const SessionSchema = RgLimitsSnapshotSchema.shape.session.unwrap().unwrap();

export async function readProjectedLimits(db: RgProjectionDb, userIds: readonly User['id'][]) {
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

export type ProjectedLimitRow = Awaited<ReturnType<typeof readProjectedLimits>>[number];

function projectedSession({ userId, ...row }: SessionRow): ProjectedSession {
  const parsed = SessionSchema.safeParse(row);
  if (parsed.success) {
    return parsed.data;
  }
  rgProjectionLogger.error(
    { userId, limitId: row.limitId, issues: parsed.error.issues },
    'session user_limit row fails the snapshot contract; projected as refusing every bet',
  );
  return SessionSchema.parse({ limitId: row.limitId, minutes: 1, startedAt: null });
}

export function projectedLimit(row: ProjectedLimitRow): ProjectedLimit {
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
  rgProjectionLogger.error(
    { userId: row.userId, limitId: row.limitId, issues: parsed.error.issues },
    'user_limit row fails the snapshot contract; projected as refusing every move',
  );
  return LimitSchema.parse({ ...limit, amount: '0', currency: null });
}

export function rgLimitsSnapshotOf({
  userId,
  version,
  rows,
  sessionRow,
}: {
  userId: User['id'];
  version: number;
  rows: readonly ProjectedLimitRow[];
  sessionRow: SessionRow | undefined;
}) {
  return {
    userId,
    version,
    limits: rows.map(projectedLimit),
    session: sessionRow ? projectedSession(sessionRow) : null,
  } satisfies RgLimitsSnapshot;
}
