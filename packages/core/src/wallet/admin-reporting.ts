import type { AdminTxListOptions, AdminWalletReporting } from '@openora/core/contracts';
import { DrizzleService, pageToOffset } from '@openora/core/server';
import { and, asc, between, count, desc, eq, gte, inArray, lte, or, sum } from 'drizzle-orm';
import { wallet, walletTransaction } from './schema/index.js';

const UUID_HEX_LENGTH = 32;
const HEX_PREFIX = /^[0-9a-f]+$/;

const toUuid = (hex: string) =>
  `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;

export function uuidPrefixRange(search: string): { from: string; to: string } | null {
  const hex = search.toLowerCase().replaceAll('-', '');
  if (!HEX_PREFIX.test(hex) || hex.length > UUID_HEX_LENGTH) {
    return null;
  }
  return {
    from: toUuid(hex.padEnd(UUID_HEX_LENGTH, '0')),
    to: toUuid(hex.padEnd(UUID_HEX_LENGTH, 'f')),
  };
}

function searchCondition(search: string) {
  const idRange = uuidPrefixRange(search);
  return or(
    idRange ? between(walletTransaction.id, idRange.from, idRange.to) : undefined,
    eq(walletTransaction.providerRefId, search),
    eq(walletTransaction.txHash, search),
  );
}

export function createAdminWalletReporting(drizzle: DrizzleService): AdminWalletReporting {
  return {
    totals: () => totals(drizzle),
    listTransactions: (options) => listTransactions(drizzle, options),
    getTransaction: (id) => getTransaction(drizzle, id),
  };
}

async function totals(drizzle: DrizzleService) {
  const db = drizzle.db;
  const [deposits, withdrawals] = await Promise.all([
    db
      .select({ total: sum(walletTransaction.amount) })
      .from(walletTransaction)
      .where(and(eq(walletTransaction.type, 'deposit'), eq(walletTransaction.status, 'completed')))
      .then(([r]) => r?.total ?? '0'),
    db
      .select({ total: sum(walletTransaction.amount) })
      .from(walletTransaction)
      .where(
        and(eq(walletTransaction.type, 'withdrawal'), eq(walletTransaction.status, 'completed')),
      )
      .then(([r]) => r?.total ?? '0'),
  ]);
  return { deposits, withdrawals };
}

async function listTransactions(
  drizzle: DrizzleService,
  {
    page,
    limit,
    userIds,
    type,
    currency,
    rail,
    status,
    dateFrom,
    dateTo,
    amountMin,
    amountMax,
    search,
    sortBy,
    sortOrder,
  }: AdminTxListOptions,
) {
  const db = drizzle.db;
  const conditions = [
    userIds && userIds.length > 0 ? inArray(wallet.userId, userIds) : undefined,
    type ? eq(walletTransaction.type, type) : undefined,
    currency ? eq(walletTransaction.currency, currency) : undefined,
    rail ? eq(walletTransaction.rail, rail) : undefined,
    status ? eq(walletTransaction.status, status) : undefined,
    dateFrom ? gte(walletTransaction.createdAt, dateFrom) : undefined,
    dateTo ? lte(walletTransaction.createdAt, dateTo) : undefined,
    amountMin !== undefined ? gte(walletTransaction.amount, amountMin) : undefined,
    amountMax !== undefined ? lte(walletTransaction.amount, amountMax) : undefined,
    search ? searchCondition(search) : undefined,
  ].filter(Boolean);
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const counted = db.select({ n: count() }).from(walletTransaction).$dynamic();
  const [rows, [{ n }]] = await Promise.all([
    db
      .select({ tx: walletTransaction, walletUserId: wallet.userId })
      .from(walletTransaction)
      .innerJoin(wallet, eq(walletTransaction.walletId, wallet.id))
      .where(where)
      .orderBy(
        ((sortOrder ?? 'desc') === 'asc' ? asc : desc)(
          {
            createdAt: walletTransaction.createdAt,
            amount: walletTransaction.amount,
            type: walletTransaction.type,
            status: walletTransaction.status,
            currency: walletTransaction.currency,
            rail: walletTransaction.rail,
            reviewedAt: walletTransaction.reviewedAt,
          }[sortBy ?? 'createdAt'],
        ),
        desc(walletTransaction.id),
      )
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    (userIds && userIds.length > 0
      ? counted.innerJoin(wallet, eq(walletTransaction.walletId, wallet.id))
      : counted
    ).where(where),
  ]);
  return {
    rows: rows.map(({ tx, walletUserId }) => ({
      id: tx.id,
      userId: walletUserId,
      type: tx.type,
      amount: tx.amount,
      currency: tx.currency,
      status: tx.status,
      rail: tx.rail ?? null,
      createdAt: tx.createdAt,
    })),
    total: Number(n),
  };
}

async function getTransaction(drizzle: DrizzleService, id: string) {
  const [row] = await drizzle.db
    .select({ tx: walletTransaction, walletUserId: wallet.userId })
    .from(walletTransaction)
    .innerJoin(wallet, eq(walletTransaction.walletId, wallet.id))
    .where(eq(walletTransaction.id, id));
  if (!row) {
    return null;
  }
  const { tx, walletUserId } = row;
  return {
    id: tx.id,
    userId: walletUserId,
    type: tx.type,
    amount: tx.amount,
    currency: tx.currency,
    status: tx.status,
    rail: tx.rail ?? null,
    createdAt: tx.createdAt,
    providerName: tx.providerName ?? null,
    providerRefId: tx.providerRefId ?? null,
    reviewedBy: tx.reviewedBy ?? null,
    reviewedAt: tx.reviewedAt ?? null,
    reviewReason: tx.reviewReason ?? null,
  };
}
