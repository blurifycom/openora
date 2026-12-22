import { sql } from 'drizzle-orm';
import type { DrizzleTx } from '@openora/core/server';
import type { Wallet } from '../../schema/index.js';
import { checkedPairs } from './check-ledger-page.js';
import { defaultCut } from './default-cut.js';
import { ledgerAfter, stampedEstimate, latestBaseline } from './ledger-after.js';
import type { LedgerPairCheck } from './ledger-pair-key.js';

export type LedgerPairState = Pick<LedgerPairCheck, 'baselineId' | 'unpricedRows'> & {
  drift: string;
};

async function lockBalanceRow(txn: DrizzleTx, walletId: Wallet['id'], currency: string) {
  await txn.execute(sql`
    select 1 from wallet_balance
    where wallet_id = ${walletId} and currency = ${currency}
    for update`);
}

export async function lockAndCheckLedgerPair(
  txn: DrizzleTx,
  walletId: Wallet['id'],
  currency: string,
): Promise<LedgerPairState | null> {
  await lockBalanceRow(txn, walletId, currency);
  const { rows } = await txn.execute<{
    baseline_id: string | null;
    drift: string;
    unpriced: string;
  }>(sql`
    select c.baseline_id, (c.balance - c.expected)::text as drift, c.unpriced::text as unpriced
    from (${checkedPairs(sql`
      select b.id, b.wallet_id, b.currency, b.amount from wallet_balance b
      where b.wallet_id = ${walletId} and b.currency = ${currency}`)}) c`);
  const [row] = rows;
  return row
    ? { baselineId: row.baseline_id, drift: row.drift, unpricedRows: Number(row.unpriced) }
    : null;
}

export async function lockAndEstimateBackfill(
  txn: DrizzleTx,
  walletId: Wallet['id'],
  currency: string,
): Promise<{ baselineId: LedgerPairCheck['baselineId']; drift: string | null } | null> {
  await lockBalanceRow(txn, walletId, currency);
  const cut = await defaultCut(txn);
  const { rows } = await txn.execute<{ baseline_id: string | null; drift: string | null }>(sql`
    select bl.id as baseline_id, (p.amount - l.total - e.estimate)::text as drift
    from (
      select p.*, ${cut} as as_of from (
        select b.wallet_id, b.currency, b.amount from wallet_balance b
        where b.wallet_id = ${walletId} and b.currency = ${currency}) p) p
    cross join lateral ${ledgerAfter(sql`p.as_of`)} l
    left join lateral ${stampedEstimate(sql`p.as_of`)} e on true
    left join lateral ${latestBaseline} bl on true`);
  const [row] = rows;
  return row ? { baselineId: row.baseline_id, drift: row.drift } : null;
}
