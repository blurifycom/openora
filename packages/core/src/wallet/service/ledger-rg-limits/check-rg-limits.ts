import { eq, and, ne, sql, desc, inArray, asc } from 'drizzle-orm';
import {
  type ExchangeRateReader,
  type User,
  type RgLimitDecision,
  limitSlotKey,
  periodWindow,
} from '@openora/core/contracts';
import {
  type DrizzleTx,
  sumInPivot,
  moneyCompare,
  moneyAdd,
  withAdvisoryXactLocks,
} from '@openora/core/server';
import { ledgerSessionLimit, ledgerUserLimit } from '../../schema/index.js';
import { databaseClock } from '../shared/assert-fresh.js';
import type { RgLimitsDeps } from './deps.js';
import type {
  RgLimitRow,
  CurrencyTotal,
  Refusal,
  LedgerSessionLimitRow,
  GatedType,
  StakeCheck,
} from './ledger-rg-limits.types.js';
import { projectionKey } from './replace-projection.js';
import { sessionSlotKey, sessionRefusalOf } from './session-refusal-of.js';
import { withSpend } from './with-spend.js';

async function refusalOf(
  { type, period, amount, currency, spent }: RgLimitRow & { spent: CurrencyTotal[] },
  stake: CurrencyTotal,
  rates: ExchangeRateReader | undefined,
  db: DrizzleTx,
): Promise<Refusal | null> {
  const base = { allowed: false, limitType: type, period, limit: amount, currency } as const;
  const used = currency && (await sumInPivot(spent, currency, rates, db));
  const attempted = currency && (await sumInPivot([stake], currency, rates, db));
  if (!used || !attempted) {
    return { ...base, used: amount };
  }
  return moneyCompare(moneyAdd(used, attempted), amount) > 0
    ? { ...base, used: moneyCompare(used, '0') < 0 ? '0' : used }
    : null;
}

async function readSession(
  db: DrizzleTx,
  userId: User['id'],
): Promise<LedgerSessionLimitRow | null> {
  const [row] = await db
    .select()
    .from(ledgerSessionLimit)
    .where(eq(ledgerSessionLimit.userId, userId));
  return row ?? null;
}

export async function referenceCurrency(tx: unknown, userId: User['id']): Promise<string | null> {
  const [row] = await (tx as DrizzleTx)
    .select({ currency: ledgerUserLimit.currency })
    .from(ledgerUserLimit)
    .where(and(eq(ledgerUserLimit.userId, userId), ne(ledgerUserLimit.type, 'loss')))
    .orderBy(sql`${ledgerUserLimit.type} = 'deposit' desc`, desc(ledgerUserLimit.changedAt))
    .limit(1);
  return row?.currency?.toUpperCase() ?? null;
}

function readLimits(db: DrizzleTx, userId: User['id'], types: readonly GatedType[]) {
  return db
    .select()
    .from(ledgerUserLimit)
    .where(and(eq(ledgerUserLimit.userId, userId), inArray(ledgerUserLimit.type, [...types])))
    .orderBy(asc(ledgerUserLimit.period), asc(ledgerUserLimit.limitId));
}

export async function checkRgLimits(
  deps: RgLimitsDeps,
  db: DrizzleTx,
  { userId, types, stake, withSession = false }: StakeCheck,
): Promise<RgLimitDecision> {
  const scanned = await readLimits(db, userId, types);
  const scannedSession = withSession ? await readSession(db, userId) : null;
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
          await readLimits(db, userId, types),
          withSession ? await readSession(db, userId) : null,
        ] as const,
    ),
  );
  const now = await databaseClock(db);
  const sessionRefusal = session ? sessionRefusalOf(session, now) : null;
  if (sessionRefusal) {
    return sessionRefusal;
  }
  const gated = types
    .flatMap((type) => limits.filter((limit) => limit.type === type))
    .map((limit) => ({ ...limit, from: periodWindow(limit.period, now).from }));
  for (const limit of await withSpend(db, userId, gated)) {
    const refusal = await refusalOf(limit, stake, deps.rates, db);
    if (refusal) {
      return refusal;
    }
  }
  return { allowed: true };
}
