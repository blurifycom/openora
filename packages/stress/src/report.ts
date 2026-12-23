import type { IndexUse, OutboxResult, StatementResult } from './database-stats.ts';
import type { Violations } from './invariants.ts';
import type { LoadResult } from './k6.ts';
import type { ServerStats } from './server.ts';

export type ProfileReport = {
  profile: string;
  load: LoadResult;
  server: ServerStats;
  outbox: OutboxResult;
  waits: Record<string, number>;
  statements: { totalMs: number; calls: number; top: StatementResult[] };
};

export type StressReport = {
  label: string;
  profiles: ProfileReport[];
  violations: Violations;
  indexes: IndexUse[];
};

export const toTable = (header: readonly string[], rows: readonly (readonly string[])[]): string =>
  [header, header.map(() => '---'), ...rows].map((row) => `| ${row.join(' | ')} |`).join('\n');

const ms = (value: number) => value.toFixed(1);
const cell = (text: string) => text.replaceAll('|', '\\|');

function renderProfile({ profile, load, server, outbox, waits, statements }: ProfileReport) {
  const routes = Object.entries(load.routes).map(([route, result]) => [
    route,
    String(result.requests),
    String(result.failed),
    ...[result.p50, result.p95, result.p99, result.max].map(ms),
  ]);
  const queries = statements.top.map(({ query, calls, totalMs, meanMs }) => [
    cell(query),
    String(calls),
    ms(totalMs),
    meanMs.toFixed(3),
  ]);
  return [
    `## ${profile}`,
    `${load.requestsPerSecond.toFixed(0)} requests/s, ${load.droppedIterations} dropped iterations. ` +
      `Event loop ${(server.eventLoopUtilization * 100).toFixed(0)}% busy, ` +
      `delay p99 ${ms(server.eventLoopDelayMs.p99)} ms, CPU ${ms(server.cpuSeconds)} s, ` +
      `heap ${server.heapMb} MB.`,
    `Outbox: ${outbox.events} events, lag p50 ${ms(outbox.lagP50Ms)} ms, ` +
      `p95 ${ms(outbox.lagP95Ms)} ms, max ${ms(outbox.lagMaxMs)} ms, ` +
      `drained ${outbox.drainMs} ms after the load.`,
    `Database: ${statements.calls} statements, ${ms(statements.totalMs)} ms. ` +
      `Waits: ${Object.entries(waits)
        .slice(0, 6)
        .map(([wait, seen]) => `${wait} ${seen}`)
        .join(', ')}.`,
    toTable(['route', 'requests', 'failed', 'p50', 'p95', 'p99', 'max'], routes),
    toTable(['statement', 'calls', 'total ms', 'mean ms'], queries),
  ].join('\n\n');
}

export function renderReport({ label, profiles, violations, indexes }: StressReport): string {
  return [
    `# ${label}`,
    toTable(
      ['invariant', 'violations'],
      Object.entries(violations).map(([name, found]) => [name, String(found)]),
    ),
    ...profiles.map(renderProfile),
    '## Index use',
    toTable(
      ['table', 'index', 'scans', 'MB'],
      indexes.map(({ table, index, scans, sizeMb }) => [table, index, String(scans), ms(sizeMb)]),
    ),
    '',
  ].join('\n\n');
}
