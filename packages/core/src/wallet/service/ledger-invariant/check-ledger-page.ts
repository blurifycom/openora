import { type SQL, sql } from 'drizzle-orm';
import type { DrizzleDb } from '@openora/core/server';
import type { WalletJobRun } from '../../schema/index.js';
import { type LedgerCut, baselineCut } from './default-cut.js';
import { latestBaseline, ledgerAfter, effect } from './ledger-after.js';
import { type LedgerPairCheck, LEDGER_FINDING_LABEL, breachKeyPrefix } from './ledger-pair-key.js';

export function balancePage(afterId: string | null, limit: number): SQL {
  return sql`select b.id, b.wallet_id, b.currency, b.amount from wallet_balance b
    ${afterId === null ? sql`` : sql`where b.id > ${afterId}`}
    order by b.id limit ${limit}`;
}

export function checkedPairs(pairs: SQL): SQL {
  return sql`select p.id, p.wallet_id, p.currency, p.amount as balance, bl.id as baseline_id,
      bl.as_of as base_as_of, coalesce(bl.amount, 0) + l.total as expected, l.unpriced
    from (${pairs}) p
    left join lateral ${latestBaseline} bl on true
    cross join lateral ${ledgerAfter(sql`bl.as_of`)} l`;
}

export async function checkLedgerPage(
  db: DrizzleDb,
  afterId: string | null,
  limit: number,
  runId: WalletJobRun['runId'],
  cut: LedgerCut,
): Promise<LedgerPairCheck[]> {
  const { rows } = await db.execute<{
    id: string;
    wallet_id: string;
    currency: string;
    balance: string;
    expected: string;
    unpriced_rows: string;
    baseline_id: string | null;
    advanced_to: string | null;
  }>(sql`
    with p as (${balancePage(afterId, limit)}),
    c as (
      select p.*, ${baselineCut(cut)} as cut from (${checkedPairs(sql`select * from p`)}) p),
    adv as (
      insert into wallet_balance_baseline (wallet_id, currency, amount, as_of, run_id)
      select c.wallet_id, c.currency, c.expected - a.total, c.cut, ${runId}
      from c cross join lateral (
        select coalesce(sum(${effect}), 0) as total from wallet_transaction t
        where t.wallet_id = c.wallet_id and upper(t.currency) = c.currency
          and t.created_at > c.cut) a
      where c.unpriced = 0 and c.balance = c.expected
        and (c.base_as_of is null or c.cut > c.base_as_of)
        and (exists (
            select 1 from wallet_transaction t
            where t.wallet_id = c.wallet_id and upper(t.currency) = c.currency
              and (c.base_as_of is null or t.created_at > c.base_as_of) and t.created_at <= c.cut)
          or exists (
            select 1 from wallet_reconciliation_finding f
            where f.kind = 'ledger_invariant_breach' and f.provider_name = ${LEDGER_FINDING_LABEL}
              and starts_with(f.external_id, ${breachKeyPrefix})))
      returning id, wallet_id, currency
    )
    select c.id, c.wallet_id, c.currency, c.balance, c.expected::text as expected,
      c.unpriced::text as unpriced_rows, c.baseline_id,
      (select adv.id from adv where adv.wallet_id = c.wallet_id and adv.currency = c.currency)
        as advanced_to
    from c
    order by c.id`);
  return rows.map((row) => ({
    id: row.id,
    walletId: row.wallet_id,
    currency: row.currency,
    balance: row.balance,
    expected: row.expected,
    unpricedRows: Number(row.unpriced_rows),
    baselineId: row.baseline_id,
    advancedTo: row.advanced_to,
  }));
}
