import { sum, and, eq, like, isNotNull } from 'drizzle-orm';
import type {
  WalletProviderTransaction,
  WalletProviderTransactionQuery,
  User,
} from '@openora/core/contracts';
import { escapeLike } from '@openora/core/server';
import { walletTransaction, wallet } from '../../schema/index.js';
import { providerRefCondition } from '../shared/provider-ref-condition.js';
import { type WalletReaderDeps, readerDb } from './deps.js';

function toProviderTransaction(
  row: typeof walletTransaction.$inferSelect,
  userId: User['id'],
): WalletProviderTransaction {
  if (row.providerName === null || row.providerRefId === null) {
    throw new Error('toProviderTransaction: matched row is missing its provider ref columns');
  }
  return {
    id: row.id,
    walletId: row.walletId,
    userId,
    type: row.type,
    amount: row.amount,
    currency: row.currency,
    status: row.status,
    providerName: row.providerName,
    providerRefId: row.providerRefId,
    externalRoundId: row.externalRoundId,
    metadata: row.metadata,
    createdAt: row.createdAt,
  };
}

export async function sumProviderTransactions(
  deps: WalletReaderDeps,
  query: WalletProviderTransactionQuery,
  tx: unknown,
): Promise<string> {
  const [row] = await readerDb(deps, tx)
    .select({ total: sum(walletTransaction.amount) })
    .from(walletTransaction)
    .where(
      and(
        eq(walletTransaction.externalRoundId, query.externalRoundId),
        eq(walletTransaction.providerName, query.providerName),
        eq(walletTransaction.type, query.type),
        eq(walletTransaction.status, 'completed'),
        like(walletTransaction.providerRefId, `%:${escapeLike(query.providerRefSuffix)}`),
      ),
    );
  return row?.total ?? '0';
}

export async function findProviderTransaction(
  deps: WalletReaderDeps,
  providerName: string,
  providerRefId: WalletProviderTransaction['providerRefId'],
): Promise<WalletProviderTransaction | null> {
  const [row] = await deps.drizzle.db
    .select({ transaction: walletTransaction, userId: wallet.userId })
    .from(walletTransaction)
    .innerJoin(wallet, eq(walletTransaction.walletId, wallet.id))
    .where(providerRefCondition(providerName, providerRefId));
  return row ? toProviderTransaction(row.transaction, row.userId) : null;
}

export async function findOwnProviderTransaction(
  deps: WalletReaderDeps,
  userId: User['id'],
  transactionId: WalletProviderTransaction['id'],
): Promise<WalletProviderTransaction | null> {
  const [row] = await deps.drizzle.db
    .select({ transaction: walletTransaction })
    .from(walletTransaction)
    .innerJoin(wallet, eq(walletTransaction.walletId, wallet.id))
    .where(
      and(
        eq(wallet.userId, userId),
        eq(walletTransaction.id, transactionId),
        isNotNull(walletTransaction.providerName),
        isNotNull(walletTransaction.providerRefId),
      ),
    );
  return row ? toProviderTransaction(row.transaction, userId) : null;
}
