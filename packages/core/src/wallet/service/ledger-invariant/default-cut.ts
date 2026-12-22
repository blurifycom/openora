import { sql, type SQL } from 'drizzle-orm';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';

const TERMINAL_STATUSES = sql.raw(`('completed', 'failed', 'rejected', 'cancelled', 'refunded')`);

export const DEFAULT_LEDGER_BASELINE_GRACE_SECONDS = 60 * 60;

type OldestOpenTransaction = {
  pid: number;
  applicationName: string;
  ageSeconds: number;
};

export type OpenTransactionBound = {
  cutBefore: string;
  oldest: OldestOpenTransaction | null;
};

export async function readOpenTransactionBound(
  db: DrizzleDb | DrizzleTx,
): Promise<OpenTransactionBound> {
  const { rows } = await db.execute<{
    cut_before: string;
    pid: number | null;
    application_name: string | null;
    age_seconds: number | null;
  }>(sql`
    select least(now(), o.xact_start)::text as cut_before, o.pid, o.application_name,
      extract(epoch from now() - o.xact_start)::float8 as age_seconds
    from (select 1) one
    left join lateral (
      select a.pid, a.application_name, a.xact_start from pg_stat_activity a
      where a.datname = current_database() and a.pid <> pg_backend_pid()
        and a.backend_type = 'client backend' and a.xact_start is not null
      order by a.xact_start limit 1) o on true`);
  const [row] = rows;
  if (!row) {
    throw new Error('readOpenTransactionBound: the bound query returned no row');
  }
  return {
    cutBefore: row.cut_before,
    oldest:
      row.pid === null
        ? null
        : {
            pid: row.pid,
            applicationName: row.application_name ?? '',
            ageSeconds: Number(row.age_seconds),
          },
  };
}

export type LedgerCut = {
  graceSeconds: number;
  cutBefore: OpenTransactionBound['cutBefore'];
};

export const baselineCut = ({ graceSeconds, cutBefore }: LedgerCut) => sql`least(
  now() - make_interval(secs => ${graceSeconds}), (
  select min(o.created_at) - interval '1 microsecond' from wallet_transaction o
  where o.wallet_id = p.wallet_id and upper(o.currency) = p.currency
    and o.status not in ${TERMINAL_STATUSES}),
  ${cutBefore}::timestamptz - interval '1 microsecond')`;

export async function defaultCut(db: DrizzleDb | DrizzleTx): Promise<SQL> {
  const { cutBefore } = await readOpenTransactionBound(db);
  return baselineCut({ graceSeconds: DEFAULT_LEDGER_BASELINE_GRACE_SECONDS, cutBefore });
}
