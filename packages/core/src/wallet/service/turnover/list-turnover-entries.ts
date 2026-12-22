import { sql, and, eq, desc } from 'drizzle-orm';
import type { TurnoverEntry, AdminTurnoverEntry, User } from '@openora/core/contracts';
import type {
  TurnoverEntriesQuery,
  TurnoverEntriesPage,
  AdminTurnoverEntriesPage,
} from '../../contract/index.js';
import { walletTurnoverEntry } from '../../schema/index.js';
import { type WalletTurnoverDeps, turnoverOn } from './deps.js';
import type { EntryRow } from './turnover.types.js';

function toEntry(row: EntryRow): TurnoverEntry {
  return {
    id: row.id,
    source: row.source,
    currency: row.currency,
    amount: row.amount,
    multiplier: row.multiplier,
    pivotValue: row.pivotValue,
    required: row.required,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    pricedAt: row.pricedAt?.toISOString() ?? null,
    clearedAt: row.clearedAt?.toISOString() ?? null,
  };
}

function toAdminEntry(row: EntryRow): AdminTurnoverEntry {
  return { ...toEntry(row), clearedBy: row.clearedBy, clearReason: row.clearReason };
}

async function entryRows(
  deps: WalletTurnoverDeps,
  userId: User['id'],
  { cursor, limit }: TurnoverEntriesQuery,
  { whileOff }: { whileOff: boolean },
): Promise<{ rows: EntryRow[]; nextCursor: string | null }> {
  if (!turnoverOn(deps) && !whileOff) {
    return { rows: [], nextCursor: null };
  }
  const after =
    cursor === undefined
      ? undefined
      : sql`(${walletTurnoverEntry.createdAt}, ${walletTurnoverEntry.id}) < (select ${walletTurnoverEntry.createdAt}, ${walletTurnoverEntry.id} from ${walletTurnoverEntry} where ${walletTurnoverEntry.id} = ${cursor} and ${walletTurnoverEntry.userId} = ${userId})`;
  const rows = await deps.deps.drizzle.db
    .select()
    .from(walletTurnoverEntry)
    .where(and(eq(walletTurnoverEntry.userId, userId), after))
    .orderBy(desc(walletTurnoverEntry.createdAt), desc(walletTurnoverEntry.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    rows: page,
    nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
  };
}

export async function listTurnoverEntries(
  deps: WalletTurnoverDeps,
  userId: User['id'],
  query: TurnoverEntriesQuery,
): Promise<TurnoverEntriesPage> {
  const { rows, nextCursor } = await entryRows(deps, userId, query, { whileOff: false });
  return { items: rows.map(toEntry), nextCursor };
}

export async function listTurnoverEntriesForAdmin(
  deps: WalletTurnoverDeps,
  userId: User['id'],
  query: TurnoverEntriesQuery,
): Promise<AdminTurnoverEntriesPage> {
  const { rows, nextCursor } = await entryRows(deps, userId, query, { whileOff: true });
  return { items: rows.map(toAdminEntry), nextCursor };
}
