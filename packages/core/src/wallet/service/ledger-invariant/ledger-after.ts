import { sql, type SQL } from 'drizzle-orm';
import { DEFAULT_PAYMENT_PROVIDER } from '@openora/core/contracts';

export const SWAP_DESK_PROVIDER_LABEL = 'swap-desk';

const settledByHand = (kind: 'unknown_at_provider' | 'stuck_swap', defaultProvider: string) =>
  sql`exists (
  select 1 from wallet_reconciliation_finding f
  join wallet_transaction m on m.id = f.transaction_id
  where f.kind = ${kind} and f.status = 'resolved' and m.type = 'manual_credit'
    and m.status = 'completed'
    and m.wallet_id = t.wallet_id
    and f.provider_name = coalesce(t.provider_name, ${defaultProvider})
    and f.external_id in (t.provider_ref_id, t.id::text))`;

const hasHoldRefund = sql`exists (
  select 1 from wallet_transaction refund
  where refund.reversed_transaction_id = t.id and refund.type = 'hold_refund')`;

const moves = sql`case
  when t.type = 'deposit' then t.status = 'completed'
  when t.type = 'withdrawal' then t.status not in ('failed', 'rejected', 'cancelled', 'refunded')
    or ${hasHoldRefund} or ${settledByHand('unknown_at_provider', DEFAULT_PAYMENT_PROVIDER)}
  when t.type = 'swap_out' then t.status <> 'failed'
    or ${hasHoldRefund} or ${settledByHand('stuck_swap', SWAP_DESK_PROVIDER_LABEL)}
  else t.status = 'completed'
end`;

const credits = sql`(t.type = 'deposit'
  or (t.type not in ('withdrawal', 'swap_out') and t.direction = 'credit'))`;

export const effect = sql`case
  when not (${moves}) then 0
  when ${credits} then coalesce(t.real_share, t.amount)
  else -coalesce(t.real_share, t.amount)
end`;

export const unpriced = sql`(t.amount <> 0 and (${moves}) and (
  t.balance_after is null
  or (t.type not in ('deposit', 'withdrawal', 'swap_out') and t.direction is null)
  or (t.type = 'bet' and t.real_share is null and t.balance_after = 0
    and t.correction_requested_amount is null)))`;

export const pairRows = sql`t.wallet_id = p.wallet_id and upper(t.currency) = p.currency`;

export function stampedEstimate(asOf: SQL): SQL {
  return sql`(
    select r.balance_after + (
        select coalesce(sum(${effect}), 0) from wallet_transaction t
        where ${pairRows} and t.created_at <= ${asOf}
          and (t.created_at, t.id) > (r.created_at, r.id)) as estimate
    from (
      select t.created_at, t.id, t.balance_after from wallet_transaction t
      where ${pairRows} and t.created_at <= ${asOf} and t.balance_after is not null
        and (${moves})
      order by t.created_at desc, t.id desc limit 1) r)`;
}

export function ledgerAfter(asOf: SQL): SQL {
  return sql`(
    select coalesce(sum(${effect}), 0) as total, count(*) filter (where ${unpriced}) as unpriced
    from wallet_transaction t
    where ${pairRows} and (${asOf} is null or t.created_at > ${asOf}))`;
}

export const latestBaseline = sql`(
  select bl.id, bl.amount, bl.as_of from wallet_balance_baseline bl
  where bl.wallet_id = p.wallet_id and bl.currency = p.currency
  order by bl.as_of desc, bl.created_at desc limit 1)`;
