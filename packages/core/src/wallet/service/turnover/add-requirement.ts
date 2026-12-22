import { and, eq } from 'drizzle-orm';
import {
  type AddTurnoverRequirementResult,
  WalletReplayMismatchError,
  type AddTurnoverRequirementArgs,
  TurnoverDisabledError,
  WalletCommandAmountError,
} from '@openora/core/contracts';
import {
  type DrizzleDb,
  moneyEquals,
  moneyScaleBy,
  moneyAdd,
  isPositiveMoney,
} from '@openora/core/server';
import { walletTurnoverEntry, walletTurnover } from '../../schema/index.js';
import { type WalletTurnoverDeps, turnoverOn } from './deps.js';
import { readTurnoverRow, lockTurnoverRow, isMet, writeTurnoverRow } from './lock-turnover-row.js';
import { price } from './price-pending-now.js';
import type { NewEntry, TurnoverCredit } from './turnover.types.js';

async function findReplay(
  db: DrizzleDb,
  entry: NewEntry,
): Promise<AddTurnoverRequirementResult | null> {
  const [existing] = await db
    .select()
    .from(walletTurnoverEntry)
    .where(
      and(
        eq(walletTurnoverEntry.source, entry.source),
        eq(walletTurnoverEntry.sourceRef, entry.sourceRef),
      ),
    );
  if (!existing) {
    return null;
  }
  if (
    existing.userId !== entry.userId ||
    existing.currency !== entry.currency.toUpperCase() ||
    !moneyEquals(existing.amount, entry.amount)
  ) {
    throw new WalletReplayMismatchError(entry.source, entry.sourceRef, existing.id);
  }
  return { entryId: existing.id, status: existing.status, replayed: true };
}

async function addEntry(
  deps: WalletTurnoverDeps,
  tx: unknown,
  entry: NewEntry,
): Promise<AddTurnoverRequirementResult> {
  const db = tx as DrizzleDb;
  const replay = await findReplay(db, entry);
  if (replay) {
    return replay;
  }
  const pivotCurrency =
    (await readTurnoverRow(db, entry.userId))?.pivotCurrency ?? deps.deps.pivotCurrency;
  const pivotValue = await price(deps, {
    amount: entry.amount,
    currency: entry.currency,
    pivotCurrency,
    tx,
  });
  await db
    .insert(walletTurnover)
    .values({ userId: entry.userId, pivotCurrency: deps.deps.pivotCurrency })
    .onConflictDoNothing({ target: walletTurnover.userId });
  const row = await lockTurnoverRow(db, entry.userId);
  if (!row) {
    throw new Error('turnover row missing after its upsert');
  }
  const requiredInCurrency = moneyScaleBy(entry.amount, entry.multiplier);
  const required = pivotValue === null ? null : moneyScaleBy(pivotValue, entry.multiplier);
  const [inserted] = await db
    .insert(walletTurnoverEntry)
    .values({
      ...entry,
      currency: entry.currency.toUpperCase(),
      requiredInCurrency,
      pivotValue,
      required,
      status: required === null ? 'pending' : 'counted',
      pricedAt: required === null ? null : new Date(),
    })
    .onConflictDoNothing({
      target: [walletTurnoverEntry.source, walletTurnoverEntry.sourceRef],
    })
    .returning({ id: walletTurnoverEntry.id, status: walletTurnoverEntry.status });
  if (!inserted) {
    const existing = await findReplay(db, entry);
    if (!existing) {
      throw new Error('turnover entry missing after its conflict');
    }
    return existing;
  }
  const progress = isMet(deps, row) ? row.required : row.progress;
  await writeTurnoverRow(
    deps,
    db,
    row,
    required === null
      ? { progress, pendingCount: row.pendingCount + 1 }
      : { progress, required: moneyAdd(row.required, required) },
  );
  return { entryId: inserted.id, status: inserted.status, replayed: false };
}

export async function addRequirement(
  deps: WalletTurnoverDeps,
  tx: unknown,
  { userId, currency, requiredInCurrency, source, sourceRef }: AddTurnoverRequirementArgs,
): Promise<AddTurnoverRequirementResult> {
  if (!turnoverOn(deps)) {
    throw new TurnoverDisabledError();
  }
  if (!isPositiveMoney(requiredInCurrency)) {
    throw new WalletCommandAmountError('turnover requirement', requiredInCurrency);
  }
  return addEntry(deps, tx, {
    userId,
    source,
    sourceRef,
    currency,
    amount: requiredInCurrency,
    multiplier: '1',
  });
}

export async function addCredit(
  deps: WalletTurnoverDeps,
  tx: unknown,
  { kind, ...credit }: TurnoverCredit,
): Promise<AddTurnoverRequirementResult | null> {
  if (!turnoverOn(deps) || !deps.deps.config.creditTypes.includes(kind)) {
    return null;
  }
  return addEntry(deps, tx, { ...credit, source: kind, multiplier: deps.deps.config.multiplier });
}
