import { setTimeout as delay } from 'node:timers/promises';
import type { Pool } from 'pg';

const SAMPLE_INTERVAL_MS = 200;
const DRAIN_INTERVAL_MS = 100;
const DRAIN_LIMIT_MS = 120_000;
const TOP_STATEMENTS = 12;

type StatementTotals = { query: string; calls: number; totalMs: number };

export type StatementResult = StatementTotals & { meanMs: number };

export type OutboxResult = {
  events: number;
  drainMs: number;
  lagP50Ms: number;
  lagP95Ms: number;
  lagMaxMs: number;
};

export type IndexUse = { index: string; table: string; scans: number; sizeMb: number };

export async function readStatements(pool: Pool): Promise<Map<string, StatementTotals>> {
  const { rows } = await pool.query<StatementTotals & { id: string }>(
    `select queryid::text || ':' || userid || ':' || toplevel as id,
            left(regexp_replace(query, '\\s+', ' ', 'g'), 220) as query,
            calls::float8 as calls, total_exec_time as "totalMs"
     from pg_stat_statements
     where dbid = (select oid from pg_database where datname = current_database())`,
  );
  return new Map(rows.map(({ id, ...totals }) => [id, totals]));
}

export function statementsSince(
  before: Map<string, StatementTotals>,
  after: Map<string, StatementTotals>,
): { totalMs: number; calls: number; top: StatementResult[] } {
  const spent = [...after].flatMap(([id, { query, calls, totalMs }]) => {
    const earlier = before.get(id);
    const during = calls - (earlier?.calls ?? 0);
    const ms = totalMs - (earlier?.totalMs ?? 0);
    return during > 0 ? [{ query, calls: during, totalMs: ms, meanMs: ms / during }] : [];
  });
  return {
    totalMs: spent.reduce((sum, { totalMs }) => sum + totalMs, 0),
    calls: spent.reduce((sum, { calls }) => sum + calls, 0),
    top: spent.toSorted((a, b) => b.totalMs - a.totalMs).slice(0, TOP_STATEMENTS),
  };
}

export async function sampleWaits(
  pool: Pool,
  signal: AbortSignal,
): Promise<Record<string, number>> {
  const readWaits = async (): Promise<string[]> => {
    const { rows } = await pool.query<{ wait: string }>(
      `select coalesce(wait_event_type || ':' || wait_event, 'CPU') as wait
       from pg_stat_activity
       where datname = current_database() and state = 'active' and pid <> pg_backend_pid()`,
    );
    return rows.map(({ wait }) => wait);
  };
  const collect = async (seen: Map<string, number>): Promise<Map<string, number>> => {
    while (!signal.aborted) {
      for (const wait of await readWaits()) {
        seen.set(wait, (seen.get(wait) ?? 0) + 1);
      }
      await delay(SAMPLE_INTERVAL_MS);
    }
    return seen;
  };
  const seen = await collect(new Map());
  return Object.fromEntries([...seen].toSorted(([, a], [, b]) => b - a));
}

async function pendingEvents(pool: Pool): Promise<number> {
  const { rows } = await pool.query<{ pending: number }>(
    'select count(*)::int as pending from event_outbox where published_at is null',
  );
  return rows[0]?.pending ?? 0;
}

export async function drainOutbox(pool: Pool, since: Date): Promise<OutboxResult> {
  const startedAt = Date.now();
  while ((await pendingEvents(pool)) > 0) {
    if (Date.now() - startedAt > DRAIN_LIMIT_MS) {
      throw new Error(`the outbox did not drain in ${DRAIN_LIMIT_MS} ms`);
    }
    await delay(DRAIN_INTERVAL_MS);
  }
  const drainMs = Date.now() - startedAt;
  const { rows } = await pool.query<Omit<OutboxResult, 'drainMs'>>(
    `select count(*)::int as events,
            coalesce(percentile_cont(0.5) within group (order by lag), 0)::float8 as "lagP50Ms",
            coalesce(percentile_cont(0.95) within group (order by lag), 0)::float8 as "lagP95Ms",
            coalesce(max(lag), 0)::float8 as "lagMaxMs"
     from (select extract(epoch from published_at - occurred_at) * 1000 as lag
           from event_outbox where occurred_at >= $1) as published`,
    [since],
  );
  return { drainMs, ...(rows[0] ?? { events: 0, lagP50Ms: 0, lagP95Ms: 0, lagMaxMs: 0 }) };
}

export async function readIndexUse(pool: Pool): Promise<IndexUse[]> {
  const { rows } = await pool.query<IndexUse>(
    `select indexrelname as index, relname as table, idx_scan::int as scans,
            round(pg_relation_size(indexrelid) / 1048576.0, 1)::float8 as "sizeMb"
     from pg_stat_user_indexes
     where relname in ('wallet_transaction', 'event_outbox', 'game_round', 'notification')
     order by relname, idx_scan desc`,
  );
  return rows;
}
