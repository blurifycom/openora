import { sql } from 'drizzle-orm';
import type { DrizzleDb } from '@openora/core/server';
import type { WalletJobRun } from '../../schema/index.js';
import { balancePage } from './check-ledger-page.js';
import { type LedgerCut, baselineCut } from './default-cut.js';
import { pairRows, unpriced, ledgerAfter, stampedEstimate } from './ledger-after.js';
import { LEDGER_FINDING_LABEL } from './ledger-pair-key.js';

export type BackfillMismatch = {
  walletId: string;
  currency: string;
  amount: string;
  estimate: string;
};

const heldByBackfillMismatch = sql`exists (
  select 1 from wallet_reconciliation_finding f
  where f.kind = 'ledger_invariant_unchecked' and f.provider_name = ${LEDGER_FINDING_LABEL}
    and f.status = 'open'
    and starts_with(f.external_id, 'wallet:' || p.wallet_id || ':' || p.currency || ':backfill:'))`;

export async function backfillBaselinePage(
  db: DrizzleDb,
  afterId: string | null,
  limit: number,
  runId: WalletJobRun['runId'],
  cut: LedgerCut,
): Promise<{
  lastId: string | null;
  scanned: number;
  inserted: number;
  skipped: number;
  mismatches: BackfillMismatch[];
}> {
  const { rows } = await db.execute<{
    id: string;
    wallet_id: string;
    currency: string;
    amount: string | null;
    estimate: string | null;
    unpriced: string | null;
    inserted: boolean;
  }>(sql`
    with p as (${balancePage(afterId, limit)}),
    needs as (
      select p.*, ${baselineCut(cut)} as as_of
      from p
      where not exists (
          select 1 from wallet_balance_baseline bl
          where bl.wallet_id = p.wallet_id and bl.currency = p.currency)
        and exists (select 1 from wallet_transaction t where ${pairRows} and ${unpriced})
        and not ${heldByBackfillMismatch}
    ),
    priced as (
      select p.id, p.wallet_id, p.currency, p.amount - l.total as amount, p.as_of, l.unpriced,
        e.estimate
      from needs p
      cross join lateral ${ledgerAfter(sql`p.as_of`)} l
      left join lateral ${stampedEstimate(sql`p.as_of`)} e on true
    ),
    ins as (
      insert into wallet_balance_baseline (wallet_id, currency, amount, as_of, run_id)
      select wallet_id, currency, amount, as_of, ${runId} from priced
      where unpriced = 0 and (estimate is null or estimate = amount)
      returning wallet_id, currency
    )
    select p.id, p.wallet_id, p.currency, pr.amount::text as amount,
      pr.estimate::text as estimate, pr.unpriced::text as unpriced,
      exists (select 1 from ins where ins.wallet_id = p.wallet_id and ins.currency = p.currency)
        as inserted
    from p left join priced pr on pr.id = p.id
    order by p.id`);
  const judged = rows.flatMap((row) =>
    row.unpriced === null || row.amount === null
      ? []
      : [{ ...row, unpriced: Number(row.unpriced), amount: row.amount }],
  );
  return {
    lastId: rows.at(-1)?.id ?? null,
    scanned: rows.length,
    inserted: rows.filter((row) => row.inserted).length,
    skipped: judged.filter((row) => row.unpriced > 0).length,
    mismatches: judged.flatMap((row) =>
      row.unpriced > 0 || row.inserted || row.estimate === null
        ? []
        : [
            {
              walletId: row.wallet_id,
              currency: row.currency,
              amount: row.amount,
              estimate: row.estimate,
            },
          ],
    ),
  };
}
