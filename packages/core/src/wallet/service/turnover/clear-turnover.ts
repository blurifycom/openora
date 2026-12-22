import { sql, eq, and, inArray } from 'drizzle-orm';
import type { User, ClientMeta, TurnoverSummary } from '@openora/core/contracts';
import { moneyCompare } from '@openora/core/server';
import { walletTurnover, walletTurnoverEntry } from '../../schema/index.js';
import { type WalletTurnoverDeps, turnoverOn } from './deps.js';
import { lockTurnoverRow } from './lock-turnover-row.js';
import { turnoverSummary, toSummary, emptySummary } from './turnover-summary.js';

const AUDITED_ENTRY_IDS = 100;

export async function clearTurnover(
  deps: WalletTurnoverDeps,
  adminId: User['id'],
  { userId, reason }: { userId: User['id']; reason: string },
  meta?: ClientMeta,
): Promise<{ cleared: boolean; summary: TurnoverSummary }> {
  return deps.deps.drizzle.db.transaction(async (tx) => {
    const row = await lockTurnoverRow(tx, userId);
    if (!row) {
      return { cleared: false, summary: await turnoverSummary(deps, userId, tx) };
    }
    const [stamp] = await tx
      .select({ at: sql<string>`clock_timestamp()::text` })
      .from(walletTurnover)
      .where(eq(walletTurnover.userId, userId));
    if (!stamp) {
      throw new Error('turnover row missing under its lock');
    }
    const now = sql<Date>`${stamp.at}::timestamptz`;
    const cleared = await tx
      .update(walletTurnoverEntry)
      .set({ status: 'cleared', clearedAt: now, clearedBy: adminId, clearReason: reason })
      .where(
        and(
          eq(walletTurnoverEntry.userId, userId),
          inArray(walletTurnoverEntry.status, ['counted', 'pending']),
        ),
      )
      .returning({ id: walletTurnoverEntry.id });
    const owes =
      moneyCompare(row.required, '0') !== 0 ||
      moneyCompare(row.progress, '0') !== 0 ||
      row.pendingCount > 0 ||
      cleared.length > 0;
    if (!owes) {
      return { cleared: false, summary: await turnoverSummary(deps, userId, tx) };
    }
    const before = toSummary(deps, row);
    const [updated] = await tx
      .update(walletTurnover)
      .set({ required: '0', progress: '0', pendingCount: 0, clearedAt: now })
      .where(eq(walletTurnover.userId, userId))
      .returning();
    const after = toSummary(deps, updated ?? row);
    await deps.deps.audit.recordInTransaction(tx, {
      actorId: adminId,
      actorType: 'admin',
      action: 'wallet.turnover.cleared',
      resourceType: 'wallet_turnover',
      resourceId: userId,
      before: {
        pivotCurrency: before.pivotCurrency,
        required: before.required,
        progress: before.progress,
        remaining: before.remaining,
        pendingCount: before.pendingCount,
      },
      after: {
        required: after.required,
        progress: after.progress,
        remaining: after.remaining,
        pendingCount: after.pendingCount,
        reason,
        entryCount: cleared.length,
        entryIds: cleared.slice(0, AUDITED_ENTRY_IDS).map((entry) => entry.id),
      },
      ...meta,
    });
    await deps.deps.events.emitInTransaction(tx, 'wallet.turnover.cleared', {
      userId,
      clearedBy: adminId,
      pivotCurrency: before.pivotCurrency,
      required: before.required,
      progress: before.progress,
    });
    return { cleared: true, summary: turnoverOn(deps) ? after : emptySummary(deps, false) };
  });
}
