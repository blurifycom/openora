import { sql } from 'drizzle-orm';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import type { Wallet, WalletReconciliationFindingRow } from '../../schema/index.js';
import { defaultCut } from './default-cut.js';
import { latestBaseline, ledgerAfter, stampedEstimate } from './ledger-after.js';

type BaselinePoint = { id: string; amount: string; asOf: string };

export type BaselineMove = {
  before: BaselinePoint | null;
  after: BaselinePoint;
  balance: string;
  estimate: string | null;
  mismatch: string | null;
};

export async function rebaselinePair(
  db: DrizzleDb | DrizzleTx,
  walletId: Wallet['id'],
  currency: string,
  findingId: WalletReconciliationFindingRow['id'],
): Promise<BaselineMove | null> {
  const cut = await defaultCut(db);
  const { rows } = await db.execute<{
    prior_id: string | null;
    prior_amount: string | null;
    prior_as_of: string | null;
    id: string;
    amount: string;
    as_of: string;
    balance: string;
    estimate: string | null;
    mismatch: string | null;
  }>(sql`
    with p as (
      select b.wallet_id, b.currency, b.amount from wallet_balance b
      where b.wallet_id = ${walletId} and b.currency = ${currency}
    ),
    c as (
      select p.*, bl.id as prior_id, bl.amount as prior_amount, bl.as_of as prior_as_of,
        greatest(bl.as_of, ${cut}) as as_of
      from p left join lateral ${latestBaseline} bl on true
    ),
    ins as (
      insert into wallet_balance_baseline (wallet_id, currency, amount, as_of, finding_id)
      select p.wallet_id, p.currency, p.amount - l.total, p.as_of, ${findingId}
      from c p cross join lateral ${ledgerAfter(sql`p.as_of`)} l
      where l.unpriced = 0
      returning id, amount, as_of
    )
    select p.prior_id, p.prior_amount::text as prior_amount, p.prior_as_of::text as prior_as_of,
      ins.id, ins.amount::text as amount, ins.as_of::text as as_of, p.amount::text as balance,
      e.estimate::text as estimate, (ins.amount - e.estimate)::text as mismatch
    from c p cross join ins
    left join lateral ${stampedEstimate(sql`p.as_of`)} e on true`);
  const [row] = rows;
  if (!row) {
    return null;
  }
  return {
    before:
      row.prior_id !== null && row.prior_amount !== null && row.prior_as_of !== null
        ? { id: row.prior_id, amount: row.prior_amount, asOf: row.prior_as_of }
        : null,
    after: { id: row.id, amount: row.amount, asOf: row.as_of },
    balance: row.balance,
    estimate: row.estimate,
    mismatch: row.mismatch,
  };
}
