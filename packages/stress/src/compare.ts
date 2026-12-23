import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { OUTPUT_DIR } from './config.ts';
import { type ProfileReport, type StressReport, toTable } from './report.ts';

const [beforeLabel, afterLabel] = process.argv.slice(2);
if (!beforeLabel || !afterLabel) {
  throw new Error('usage: stress:compare <before label> <after label>');
}

const readReport = (label: string): StressReport =>
  JSON.parse(readFileSync(resolve(OUTPUT_DIR, `${label}.json`), 'utf8'));

const change = (before: number, after: number): string =>
  before === 0 ? 'n/a' : `${after >= before ? '+' : ''}${((after / before - 1) * 100).toFixed(0)}%`;

const toRow = (name: string, before: number, after: number): string[] => [
  name,
  before.toFixed(1),
  after.toFixed(1),
  change(before, after),
];

const total = (profile: ProfileReport, count: 'requests' | 'failed'): number =>
  Object.values(profile.load.routes).reduce((sum, route) => sum + route[count], 0);

const failures = (profile: ProfileReport): number => total(profile, 'failed');
const perRequest = (profile: ProfileReport, amount: number): number =>
  amount / Math.max(1, total(profile, 'requests'));
const cpuPerRequest = (profile: ProfileReport): number =>
  perRequest(profile, profile.server.cpuSeconds * 1000);
const callsPerRequest = (profile: ProfileReport): number =>
  perRequest(profile, profile.statements.calls);

function compareProfile(before: ProfileReport, after: ProfileReport): string {
  const routes = Object.entries(before.load.routes).flatMap(([route, earlier]) => {
    const later = after.load.routes[route];
    return later
      ? [
          toRow(`${route} p50 ms`, earlier.p50, later.p50),
          toRow(`${route} p95 ms`, earlier.p95, later.p95),
        ]
      : [];
  });
  return [
    `## ${before.profile}`,
    toTable(
      ['measure', beforeLabel ?? '', afterLabel ?? '', 'change'],
      [
        toRow('requests/s', before.load.requestsPerSecond, after.load.requestsPerSecond),
        toRow('failed requests', failures(before), failures(after)),
        toRow('server CPU ms per request', cpuPerRequest(before), cpuPerRequest(after)),
        toRow('statements per request', callsPerRequest(before), callsPerRequest(after)),
        toRow('outbox lag p95 ms', before.outbox.lagP95Ms, after.outbox.lagP95Ms),
        toRow('outbox drain ms', before.outbox.drainMs, after.outbox.drainMs),
        toRow('database ms', before.statements.totalMs, after.statements.totalMs),
        toRow('server CPU s', before.server.cpuSeconds, after.server.cpuSeconds),
        ...routes,
      ],
    ),
  ].join('\n\n');
}

const before = readReport(beforeLabel);
const after = readReport(afterLabel);
const comparison = before.profiles
  .flatMap((profile) => {
    const later = after.profiles.find((candidate) => candidate.profile === profile.profile);
    return later ? [compareProfile(profile, later)] : [];
  })
  .join('\n\n');
writeFileSync(resolve(OUTPUT_DIR, `${beforeLabel}-vs-${afterLabel}.md`), `${comparison}\n`);
process.stdout.write(`${comparison}\n`);
