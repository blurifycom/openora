import { sql, eq, and, gte, lt, asc, inArray } from 'drizzle-orm';
import { moneyCompare, walkPages } from '@openora/core/server';
import {
  type WalletJobRun,
  ledgerApiRequest,
  walletTransaction,
  wallet,
} from '../../schema/index.js';
import type { ReconciliationFindingInput } from '../reconciliation-finding/finding-values.js';
import type { CycleTally } from '../reconciliation/cycle-tally.js';
import type { ReconciliationDeps } from '../reconciliation/deps.js';
import { fileCheckFinding } from './file-and-alert.js';

type LedgerWindow = {
  runId: WalletJobRun['runId'];
  since: Date;
  until: Date;
  batchSize: number;
  tally: CycleTally;
};

type RequestCursor = { at: string; providerName: string; providerRefId: string };

function mismatchedRequests(
  deps: ReconciliationDeps,
  { since, until, batchSize }: LedgerWindow,
  after: RequestCursor | null,
) {
  const request = ledgerApiRequest;
  const tx = walletTransaction;
  const answeredWith = sql`(${request.response} ->> 'transactionId')::uuid`;
  const answeredCurrency = sql`${request.response} ->> 'currency'`;
  const expectedType = sql`CASE ${request.operation}
      WHEN 'bet' THEN 'bet' WHEN 'win' THEN 'win' ELSE 'bet_reversal' END`;
  const mismatch = sql`(
      ${tx.id} IS NULL
      OR ${tx.type}::text <> ${expectedType}
      OR ${tx.currency} <> ${answeredCurrency}
      OR ${tx.providerName} IS DISTINCT FROM ${request.providerName}
      OR ${tx.providerRefId} IS DISTINCT FROM ${request.providerRefId}
      OR (${request.amount} IS NOT NULL AND ${tx.amount} <> ${request.amount})
      OR (${request.userId} IS NOT NULL AND ${wallet.userId} IS DISTINCT FROM ${request.userId})
    )`;
  return deps.drizzle.db
    .select({
      at: sql<string>`${request.createdAt}::text`,
      providerName: request.providerName,
      providerRefId: request.providerRefId,
      operation: request.operation,
      userId: request.userId,
      amount: request.amount,
      transactionId: sql<string>`${answeredWith}`,
      currency: sql<string>`${answeredCurrency}`,
      found: tx,
      foundUserId: wallet.userId,
    })
    .from(request)
    .leftJoin(tx, eq(tx.id, answeredWith))
    .leftJoin(wallet, eq(wallet.id, tx.walletId))
    .where(
      and(
        gte(request.createdAt, since),
        lt(request.createdAt, until),
        sql`${answeredWith} IS NOT NULL`,
        mismatch,
        after
          ? sql`(${request.createdAt}, ${request.providerName}, ${request.providerRefId})
              > (${after.at}::timestamptz, ${after.providerName}, ${after.providerRefId})`
          : undefined,
      ),
    )
    .orderBy(asc(request.createdAt), asc(request.providerName), asc(request.providerRefId))
    .limit(batchSize);
}

type MismatchedRequest = Awaited<ReturnType<typeof mismatchedRequests>>[number];

function requestMismatchFinding(
  runId: WalletJobRun['runId'],
  row: MismatchedRequest,
): ReconciliationFindingInput {
  const found = row.found;
  const expected = row.operation === 'reverse' ? 'bet_reversal' : row.operation;
  const differs = found
    ? [
        found.type !== expected && `type ${found.type}`,
        found.currency !== row.currency && `currency ${found.currency}`,
        (found.providerName !== row.providerName || found.providerRefId !== row.providerRefId) &&
          `key ${found.providerName}/${found.providerRefId}`,
        row.amount !== null &&
          moneyCompare(found.amount, row.amount) !== 0 &&
          `amount ${found.amount}`,
        row.userId !== null && row.foundUserId !== row.userId && `user ${row.foundUserId}`,
      ].filter((part) => part !== false)
    : [];
  return {
    runId,
    providerName: row.providerName,
    kind: 'ledger_request_mismatch',
    currency: row.currency,
    amount: row.amount,
    transactionId: found?.id ?? null,
    externalId: row.providerRefId,
    detail: found
      ? `${row.operation} answered ${row.transactionId}, which has ${differs.join(', ')}`
      : `${row.operation} answered ${row.transactionId}, which is not on the ledger`,
  };
}

export async function reconcileLedgerRequests(
  deps: ReconciliationDeps,
  window: LedgerWindow,
): Promise<void> {
  const { runId, batchSize, tally } = window;
  const pages = walkPages({
    read: (after: RequestCursor | null) => mismatchedRequests(deps, window, after),
    next: (rows) => (rows.length < batchSize ? null : rows.at(-1)),
  });
  for await (const rows of pages) {
    const filed = await fileCheckFinding(
      deps,
      runId,
      rows.map((row) => requestMismatchFinding(runId, row)),
    );
    tally.add({ ledgerRequestMismatches: filed });
  }
}

type MoveCursor = { at: string; row: { id: string } };

function unrequestedMoves(
  deps: ReconciliationDeps,
  { since, until, batchSize }: LedgerWindow,
  after: MoveCursor | null,
) {
  const tx = walletTransaction;
  return deps.drizzle.db
    .select({ at: sql<string>`${tx.createdAt}::text`, row: tx })
    .from(tx)
    .where(
      and(
        gte(tx.createdAt, since),
        lt(tx.createdAt, until),
        inArray(tx.type, ['bet', 'win', 'bet_reversal']),
        sql`${tx.providerRefId} IS NOT NULL`,
        sql`NOT EXISTS (
            SELECT 1 FROM ${ledgerApiRequest}
            WHERE ${ledgerApiRequest.providerName} = ${tx.providerName}
              AND ${ledgerApiRequest.providerRefId} = ${tx.providerRefId}
              AND ${ledgerApiRequest.userId} IS NOT NULL
          )`,
        sql`EXISTS (
            SELECT 1 FROM ${ledgerApiRequest}
            WHERE ${ledgerApiRequest.providerName} = ${tx.providerName}
              AND ${ledgerApiRequest.createdAt} <= ${tx.createdAt}
          )`,
        after
          ? sql`(${tx.createdAt}, ${tx.id}) > (${after.at}::timestamptz, ${after.row.id})`
          : undefined,
      ),
    )
    .orderBy(asc(tx.createdAt), asc(tx.id))
    .limit(batchSize);
}

export async function reportUnrequestedLedgerMoves(
  deps: ReconciliationDeps,
  window: LedgerWindow,
): Promise<void> {
  const { runId, batchSize, tally } = window;
  const pages = walkPages({
    read: (after: MoveCursor | null) => unrequestedMoves(deps, window, after),
    next: (rows) => (rows.length < batchSize ? null : rows.at(-1)),
  });
  for await (const rows of pages) {
    const filed = await fileCheckFinding(
      deps,
      runId,
      rows.map(
        ({ row }): ReconciliationFindingInput => ({
          runId,
          providerName: row.providerName ?? '',
          kind: 'ledger_unrequested_transaction',
          currency: row.currency,
          amount: row.amount,
          transactionId: row.id,
          externalId: row.providerRefId,
          detail: `${row.type} ${row.id} moved with no Ledger API request under its key`,
        }),
      ),
    );
    tally.add({ unrequestedLedgerMoves: filed });
  }
}
