import { sql, type SQL } from 'drizzle-orm';
import {
  type WalletTransactionType,
  type WalletTransactionStatus,
  type Uuid,
  UuidSchema,
  type PaginationOptions,
  type User,
  wagerProductProviderPrefix,
  userDisplayNamesOf,
  wagerProductOfProviderName,
  resolveDisplayCurrencies,
} from '@openora/core/contracts';
import { escapeLike, pageToOffset, mapConcurrent } from '@openora/core/server';
import type {
  ManualAdjustmentDirection,
  WalletTransactionSortBy,
  WalletTransactionListQuery,
} from '../../contract/index.js';
import { walletTransaction, wallet } from '../../schema/index.js';
import { MANUAL_ADJUSTMENT_TYPES } from '../adjustment/manual-adjustment-direction.js';
import type { WalletDeps } from '../shared/deps.js';
import { toReferenceDto } from '../shared/reference-snapshot.js';
import { UnsupportedAmountCurrencyError } from '../shared/shared.errors.js';

type TransactionHistoryRow = {
  id: string;
  type: WalletTransactionType;
  amount: string;
  currency: string;
  network: string | null;
  status: WalletTransactionStatus;
  direction: ManualAdjustmentDirection | null;
  created_at: string;
  rail: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_reason: string | null;
  reference_currency: string | null;
  reference_amount: string | null;
  reference_rate: string | null;
  reference_rate_as_of: string | null;
  provider_ref_id: string | null;
  tx_hash: string | null;
  fee: string | null;
  balance_after: string | null;
  provider_name: string | null;
  metadata: string | null;
};

function claimIdOf(raw: string | null): Uuid | null {
  if (raw === null) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    const claimId =
      typeof parsed === 'object' && parsed !== null && 'claimId' in parsed ? parsed.claimId : null;
    const checked = UuidSchema.safeParse(claimId);
    return checked.success ? checked.data : null;
  } catch {
    return null;
  }
}

const TX_SORT_COLUMNS = {
  createdAt: 'created_at',
  amount: 'amount',
  type: 'type',
  status: 'status',
  currency: 'currency',
  rail: 'rail',
  reviewedAt: 'reviewed_at',
} as const satisfies Record<WalletTransactionSortBy, keyof TransactionHistoryRow>;

type TransactionHistoryQuery = PaginationOptions<
  { userId: User['id']; includeInternal?: boolean; includeGrants?: boolean } & Omit<
    WalletTransactionListQuery,
    'page' | 'limit' | 'sortBy' | 'sortOrder'
  >,
  WalletTransactionSortBy
>;

export async function getTransactions(
  deps: WalletDeps,
  {
    userId,
    page,
    limit,
    sortBy,
    sortOrder,
    amountCurrency,
    includeInternal = false,
    includeGrants = false,
    ...filters
  }: TransactionHistoryQuery,
) {
  const history = historySource(deps, { userId, includeInternal, includeGrants });
  const where = historyWhere(filters);
  const dir = (sortOrder ?? 'desc') === 'asc' ? sql`asc` : sql`desc`;
  const db = deps.drizzle.db;

  const { source, orderBy } = await historyOrder(deps, {
    history,
    sortBy,
    amountCurrency,
    dir,
  });

  const [{ rows }, { rows: counted }] = await Promise.all([
    db.execute<TransactionHistoryRow>(sql`
        select * from ${source} ${where}
        order by ${orderBy}, id desc
        limit ${limit} offset ${pageToOffset(page, limit)}`),
    db.execute<{ n: number }>(sql`select count(*)::int as n from ${history} ${where}`),
  ]);
  const reviewerNames = includeInternal
    ? await userDisplayNamesOf(
        deps.identityReader,
        rows.flatMap((tx) => (tx.reviewed_by ? [tx.reviewed_by] : [])),
      )
    : new Map<string, string>();
  return {
    items: rows.map((tx) => toHistoryItem(tx, { includeInternal, reviewerNames })),
    total: counted[0]?.n ?? 0,
    page,
    limit,
  };
}

function historySource(
  deps: Pick<WalletDeps, 'grantLedger'>,
  {
    userId,
    includeInternal,
    includeGrants,
  }: { userId: User['id']; includeInternal: boolean; includeGrants: boolean },
): SQL {
  const t = walletTransaction;
  const ledgerRows = sql`
      select ${t.id} as id, ${t.type}::text as type, ${t.amount} as amount,
        ${t.currency} as currency, ${t.network} as network, ${t.status}::text as status,
        ${t.direction}::text as direction, ${t.createdAt} as created_at, ${t.rail}::text as rail,
        ${t.reviewedBy} as reviewed_by, ${t.reviewedAt} as reviewed_at,
        ${t.reviewReason} as review_reason, ${t.referenceCurrency} as reference_currency,
        ${t.referenceAmount} as reference_amount, ${t.referenceRate} as reference_rate,
        ${t.referenceRateAsOf} as reference_rate_as_of, ${t.providerRefId} as provider_ref_id,
        ${t.txHash} as tx_hash, ${t.fee} as fee, ${t.providerName} as provider_name,
        ${t.balanceAfter} as balance_after, ${t.metadata} as metadata
      from ${t}
      where ${t.walletId} in (select ${wallet.id} from ${wallet} where ${wallet.userId} = ${userId})
      ${includeInternal ? sql`` : sql`and not (${t.type} in ('manual_credit', 'manual_debit') and ${t.status} <> 'completed')`}`;
  const grantQuery =
    includeGrants && deps.grantLedger
      ? (deps.grantLedger.ledgerRowsQuery(userId) as SQL)
      : undefined;
  const grantRows = grantQuery
    ? sql`
      union all
      select g.id, g.type, g.amount, g.currency, null, g.status, 'credit', g.created_at, null,
        null, null, null, null, null, null, null, null, null, null, null, null, null
      from (${grantQuery}) g`
    : sql``;
  return sql`(${ledgerRows} ${grantRows}) as history`;
}

function historyWhere({
  types,
  statuses,
  currencies,
  from,
  to,
  search,
  products,
}: Pick<
  TransactionHistoryQuery,
  'types' | 'statuses' | 'currencies' | 'from' | 'to' | 'search' | 'products'
>): SQL {
  const conditions = [
    types?.length ? sql`type = any(${sql.param(types)}::text[])` : undefined,
    statuses?.length ? sql`status = any(${sql.param(statuses)}::text[])` : undefined,
    currencies?.length ? sql`currency = any(${sql.param(currencies)}::text[])` : undefined,
    from ? sql`created_at >= ${from}::timestamptz` : undefined,
    to ? sql`created_at <= ${to}::timestamptz` : undefined,
    products?.length ? productCondition(products) : undefined,
    search
      ? sql`(id::text like ${`${escapeLike(search.toLowerCase())}%`} or provider_ref_id = ${search} or tx_hash = ${search})`
      : undefined,
  ].filter((condition) => condition !== undefined);
  return conditions.length ? sql`where ${sql.join(conditions, sql` and `)}` : sql``;
}

function productCondition(products: NonNullable<TransactionHistoryQuery['products']>): SQL {
  const prefixes = products.map((p) => `${escapeLike(wagerProductProviderPrefix(p))}%`);
  return sql`provider_name like any(${sql.param(prefixes)}::text[])`;
}

async function historyOrder(
  deps: WalletDeps,
  {
    history,
    sortBy,
    amountCurrency,
    dir,
  }: {
    history: SQL;
    sortBy: TransactionHistoryQuery['sortBy'];
    amountCurrency: TransactionHistoryQuery['amountCurrency'];
    dir: SQL;
  },
): Promise<{ source: SQL; orderBy: SQL }> {
  if (sortBy !== 'amount' || !amountCurrency) {
    const column = sql.identifier(TX_SORT_COLUMNS[sortBy ?? 'createdAt']);
    return { source: history, orderBy: sql`${column} ${dir}` };
  }
  const rates = await amountSortRates(deps, history, amountCurrency);
  return {
    source: sql`${history} left join unnest(${sql.param(rates.map((r) => r.currency))}::text[],
        ${sql.param(rates.map((r) => r.rate))}::numeric[]) as r(currency, rate) using (currency)`,
    orderBy: sql`(case when direction = 'debit' then -amount else amount end) * rate ${dir} nulls last`,
  };
}

function toHistoryItem(
  tx: TransactionHistoryRow,
  {
    includeInternal,
    reviewerNames,
  }: { includeInternal: boolean; reviewerNames: ReadonlyMap<string, string> },
) {
  return {
    id: tx.id,
    type: tx.type,
    amount: tx.amount,
    currency: tx.currency,
    network: tx.network,
    status: tx.status,
    direction: tx.direction,
    fee: tx.fee,
    balanceAfter: includeInternal ? tx.balance_after : null,
    createdAt: new Date(tx.created_at).toISOString(),
    reviewedBy: includeInternal ? tx.reviewed_by : null,
    reviewedByName:
      includeInternal && tx.reviewed_by ? (reviewerNames.get(tx.reviewed_by) ?? null) : null,
    reviewedAt: includeInternal && tx.reviewed_at ? new Date(tx.reviewed_at).toISOString() : null,
    reviewReason: includeInternal || MANUAL_ADJUSTMENT_TYPES.has(tx.type) ? tx.review_reason : null,
    product: wagerProductOfProviderName(tx.provider_name),
    reference: includeInternal
      ? toReferenceDto({
          referenceCurrency: tx.reference_currency,
          referenceAmount: tx.reference_amount,
          referenceRate: tx.reference_rate,
          referenceRateAsOf: tx.reference_rate_as_of ? new Date(tx.reference_rate_as_of) : null,
        })
      : null,
    claimId: includeInternal && tx.type === 'cashback' ? claimIdOf(tx.metadata) : null,
  };
}

async function amountSortRates(deps: WalletDeps, history: SQL, target: string) {
  if (!resolveDisplayCurrencies(deps.platformConfig?.displayCurrencies).includes(target)) {
    throw new UnsupportedAmountCurrencyError(target);
  }
  const { rows } = await deps.drizzle.db.execute<{ currency: string }>(
    sql`select distinct currency from ${history}`,
  );
  return mapConcurrent(rows, 5, async ({ currency }) => ({
    currency,
    rate:
      currency.toUpperCase() === target
        ? '1'
        : ((await deps.rates?.getRate(currency, target))?.rate ?? null),
  }));
}
