import type { Pool } from 'pg';

const VIOLATIONS = {
  'balance differs from the ledger': `
    select count(*)::int as found from wallet_balance b
    left join (select wallet_id, currency,
                      sum(case direction when 'credit' then amount else -amount end) as total
               from wallet_transaction where status = 'completed'
               group by wallet_id, currency) l
      on l.wallet_id = b.wallet_id and l.currency = b.currency
    where b.amount <> coalesce(l.total, 0)`,
  'negative balance': 'select count(*)::int as found from wallet_balance where amount < 0',
  'round without exactly one bet': `
    select count(*)::int as found from game_round r
    where (select count(*) from wallet_transaction t
           where t.external_round_id = r.id::text and t.type = 'bet') <> 1`,
  'round paid more than once': `
    select count(*)::int as found from (
      select 1 from wallet_transaction where type = 'win' and external_round_id is not null
      group by external_round_id having count(*) > 1) as paid_twice`,
  'race standing differs from its rounds': `
    select count(*)::int as found
    from (select race_id, user_id, sum(wagered) as total
          from promo_race_round_wager group by race_id, user_id) w
    full join promo_race_wager s on s.race_id = w.race_id and s.user_id = w.user_id
    where s.wagered is distinct from w.total`,
  'unpublished event': 'select count(*)::int as found from event_outbox where published_at is null',
} as const;

export type Violations = Record<keyof typeof VIOLATIONS, number>;

export async function countViolations(pool: Pool): Promise<Violations> {
  const counted = await Promise.all(
    Object.entries(VIOLATIONS).map(async ([name, query]) => {
      const { rows } = await pool.query<{ found: number }>(query);
      return [name, rows[0]?.found ?? -1] as const;
    }),
  );
  return Object.fromEntries(counted) as Violations;
}
