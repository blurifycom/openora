import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { OUTPUT_DIR, assertLocal, databaseUrl } from './config.ts';
import {
  drainOutbox,
  readIndexUse,
  readStatements,
  sampleWaits,
  statementsSince,
} from './database-stats.ts';
import { cloneTemplate } from './database.ts';
import { countViolations } from './invariants.ts';
import { runLoad } from './k6.ts';
import { logInAdmin } from './log-in.ts';
import { readPlayers, writePlayers } from './players-file.ts';
import { startThrowawayRedis } from './redis.ts';
import { type ProfileReport, type StressReport, renderReport } from './report.ts';
import { startServer } from './stress-server.ts';

const PROFILES = ['bets', 'hot', 'mixed', 'routes-sweep'];

type Server = Awaited<ReturnType<typeof startServer>>;

async function runProfile(server: Server, pool: Pool, profile: string): Promise<ProfileReport> {
  const before = await readStatements(pool);
  const startedAt = new Date();
  const sampling = new AbortController();
  const waits = sampleWaits(pool, sampling.signal);
  server.measure();
  const load = await runLoad(profile);
  const stats = await server.stats();
  sampling.abort();
  const outbox = await drainOutbox(pool, startedAt);
  const statements = statementsSince(before, await readStatements(pool));
  return { profile, load, server: stats, outbox, waits: await waits, statements };
}

async function runProfiles(
  server: Server,
  pool: Pool,
  profiles: readonly string[],
): Promise<ProfileReport[]> {
  const [profile, ...rest] = profiles;
  if (profile === undefined) {
    return [];
  }
  const report = await runProfile(server, pool, profile);
  process.stdout.write(`${profile}: ${report.load.requestsPerSecond.toFixed(0)} requests/s\n`);
  return [report, ...(await runProfiles(server, pool, rest))];
}

const isClean = ({
  profiles,
  violations,
}: Pick<StressReport, 'profiles' | 'violations'>): boolean =>
  Object.values(violations).every((found) => found === 0) &&
  profiles.every(({ load }) => Object.values(load.routes).every(({ failed }) => failed === 0));

assertLocal();
const [label = 'run', ...chosen] = process.argv.slice(2);
const world = readPlayers();
const url = databaseUrl(await cloneTemplate(world.template));
const stopRedis = await startThrowawayRedis();
const pool = new Pool({ connectionString: url, max: 6 });
try {
  const server = await startServer(url);
  writePlayers({ ...world, admin: await logInAdmin() });
  const profiles = await runProfiles(server, pool, chosen.length > 0 ? chosen : PROFILES);
  await server.stop();
  const indexes = await readIndexUse(pool);
  const report = { label, profiles, indexes, violations: await countViolations(pool) };
  writeFileSync(resolve(OUTPUT_DIR, `${label}.json`), JSON.stringify(report, null, 2));
  writeFileSync(resolve(OUTPUT_DIR, `${label}.md`), renderReport(report));
  process.stdout.write(renderReport(report));
  process.exitCode = isClean(report) ? 0 : 1;
} finally {
  await pool.end();
  stopRedis();
}
