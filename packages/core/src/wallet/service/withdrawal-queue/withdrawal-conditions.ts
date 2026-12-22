import { type SQL, sql, eq, inArray, gte, lte } from 'drizzle-orm';
import { UuidSchema } from '@openora/core/contracts';
import type { WithdrawalQueueSummaryFilter, WithdrawalQueueFilter } from '../../contract/index.js';
import { walletTransaction, wallet, type WalletTransaction } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';

const EVM_ADDRESS_PATTERN = /^0x[a-fA-F0-9]{40}$/;

async function withdrawalSearchCondition(deps: WalletDeps, search: string): Promise<SQL> {
  const sameAddressIgnoringCase = sql`lower(${walletTransaction.destinationAddress}) = ${search.toLowerCase()}`;
  const userIds = deps.directory ? await deps.directory.findPlayerIds(search) : [];
  const matches = [
    EVM_ADDRESS_PATTERN.test(search)
      ? sameAddressIgnoringCase
      : sql`(${sameAddressIgnoringCase} and ${walletTransaction.destinationAddress} = ${search})`,
    ...(UuidSchema.safeParse(search).success ? [eq(wallet.userId, search)] : []),
    ...(userIds.length > 0 ? [inArray(wallet.userId, userIds)] : []),
  ];
  return sql`(${sql.join(matches, sql` or `)})`;
}

export async function withdrawalConditions(
  deps: WalletDeps,
  filters: WithdrawalQueueSummaryFilter & Pick<WithdrawalQueueFilter, 'status'>,
  statuses?: readonly WalletTransaction['status'][],
) {
  return [
    eq(walletTransaction.type, 'withdrawal'),
    filters.search ? await withdrawalSearchCondition(deps, filters.search) : undefined,
    filters.status ? eq(walletTransaction.status, filters.status) : undefined,
    statuses ? inArray(walletTransaction.status, [...statuses]) : undefined,
    filters.currency ? eq(walletTransaction.currency, filters.currency) : undefined,
    filters.rail ? eq(walletTransaction.rail, filters.rail) : undefined,
    filters.minAmount === undefined ? undefined : gte(walletTransaction.amount, filters.minAmount),
    filters.maxAmount === undefined ? undefined : lte(walletTransaction.amount, filters.maxAmount),
    filters.dateFrom ? gte(walletTransaction.createdAt, new Date(filters.dateFrom)) : undefined,
    filters.dateTo ? lte(walletTransaction.createdAt, new Date(filters.dateTo)) : undefined,
  ];
}
