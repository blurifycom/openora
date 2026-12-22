import { type SQL, sql, eq, inArray, gte, lte } from 'drizzle-orm';
import { UuidSchema } from '@openora/core/contracts';
import type { WithdrawalQueueSummaryFilter, WithdrawalQueueFilter } from '../../contract/index.js';
import { walletTransaction, wallet, type WalletTransaction } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';

const EVM_ADDRESS_PATTERN = /^0x[a-fA-F0-9]{40}$/;

async function withdrawalSearchCondition(deps: WalletDeps, search: string): Promise<SQL> {
  const sameAddressIgnoringCase = sql`lower(${walletTransaction.destinationAddress}) = ${search.toLowerCase()}`;
  const matches = [
    EVM_ADDRESS_PATTERN.test(search)
      ? sameAddressIgnoringCase
      : sql`(${sameAddressIgnoringCase} and ${walletTransaction.destinationAddress} = ${search})`,
  ];
  if (UuidSchema.safeParse(search).success) {
    matches.push(eq(wallet.userId, search));
  }
  const userIds = deps.directory ? await deps.directory.findPlayerIds(search) : [];
  if (userIds.length > 0) {
    matches.push(inArray(wallet.userId, userIds));
  }
  return sql`(${sql.join(matches, sql` or `)})`;
}

export async function withdrawalConditions(
  deps: WalletDeps,
  filters: WithdrawalQueueSummaryFilter & Pick<WithdrawalQueueFilter, 'status'>,
  statuses?: readonly WalletTransaction['status'][],
) {
  const conditions = [eq(walletTransaction.type, 'withdrawal')];
  if (filters.search) {
    conditions.push(await withdrawalSearchCondition(deps, filters.search));
  }
  if (filters.status) {
    conditions.push(eq(walletTransaction.status, filters.status));
  }
  if (statuses) {
    conditions.push(inArray(walletTransaction.status, [...statuses]));
  }
  if (filters.currency) {
    conditions.push(eq(walletTransaction.currency, filters.currency));
  }
  if (filters.rail) {
    conditions.push(eq(walletTransaction.rail, filters.rail));
  }
  if (filters.minAmount !== undefined) {
    conditions.push(gte(walletTransaction.amount, filters.minAmount));
  }
  if (filters.maxAmount !== undefined) {
    conditions.push(lte(walletTransaction.amount, filters.maxAmount));
  }
  if (filters.dateFrom) {
    conditions.push(gte(walletTransaction.createdAt, new Date(filters.dateFrom)));
  }
  if (filters.dateTo) {
    conditions.push(lte(walletTransaction.createdAt, new Date(filters.dateTo)));
  }
  return conditions;
}
