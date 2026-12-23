import { hashPassword } from 'better-auth/crypto';
import { Pool } from 'pg';
import { DRIZZLE } from '@openora/core/server';
import { applyTestMigrations } from '@openora/core/testing';
import { backfillLedgerGames } from '@openora/core/casino/seed/gaming';
import { backfillRgLimits } from '@openora/core/compliance/seed';
import { backfillPlayEligibility } from '@openora/core/pam/identity/seed';
import { ledgerPlayEligibilityProjection, ledgerRgLimits } from '@openora/core/wallet/seed';
import { seedMinimal } from '@openora/testing';
import { bootStressApp } from './app.ts';
import { ADMIN, PLAYER_PASSWORD, VOLUME, assertLocal, databaseUrl } from './config.ts';
import { createTemplate } from './database.ts';
import { logIn, logInAdmin } from './log-in.ts';
import { type SignedIn, writePlayers } from './players-file.ts';
import { startThrowawayRedis } from './redis.ts';
import { serverEnv } from './server-env.ts';
import { insertVolume } from './volume.ts';

const LOGIN_BATCH = 10;
const GAMES_PLAYED = 500;

const startedAt = Date.now();
const step = (name: string) =>
  process.stdout.write(`${((Date.now() - startedAt) / 1000).toFixed(1)}s ${name}\n`);

const playerIp = (n: number) => `203.0.${Math.floor(n / 250)}.${1 + (n % 250)}`;

async function logInPlayers(from = 1): Promise<SignedIn[]> {
  if (from > VOLUME.players) {
    return [];
  }
  const batch = Array.from({ length: LOGIN_BATCH }, (_, index) => from + index).filter(
    (n) => n <= VOLUME.players,
  );
  const signedIn = await Promise.all(
    batch.map((n) => logIn(`stress.${n}@stress.example`, playerIp(n))),
  );
  return [...signedIn, ...(await logInPlayers(from + LOGIN_BATCH))];
}

async function buildTemplate(template: string): Promise<void> {
  const url = databaseUrl(template);
  Object.assign(process.env, serverEnv(url), { JOB_WORKERS: 'none' });
  await applyTestMigrations(url);
  step('migrated');

  const app = await bootStressApp(url);
  await app.listen();
  await seedMinimal(app.container, { playerCount: 0, admin: ADMIN });
  step('seeded');

  const pool = new Pool({ connectionString: url, max: 2 });
  await pool.query('create extension if not exists pg_stat_statements');
  await insertVolume(pool, await hashPassword(PLAYER_PASSWORD));
  step('volume inserted');

  const { db } = app.container.get(DRIZZLE);
  await backfillLedgerGames(db);
  await backfillPlayEligibility(db, ledgerPlayEligibilityProjection(db));
  await backfillRgLimits(db, ledgerRgLimits(db));
  step('projections filled');

  const players = await logInPlayers();
  const admin = await logInAdmin();
  step('players signed in');

  const games = await pool.query<{ id: string }>(
    `select id from game where slug like 'stress-game-%' order by slug limit ${GAMES_PLAYED}`,
  );
  await app.close();
  await pool.query('vacuum (analyze)');
  await pool.end();
  writePlayers({
    template,
    players,
    admin,
    gameIds: games.rows.map(({ id }) => id),
    categorySlug: 'stress-lobby',
  });
}

assertLocal();
const stopRedis = await startThrowawayRedis();
try {
  const template = await createTemplate();
  await buildTemplate(template);
  step(`${template} ready`);
} finally {
  stopRedis();
}
process.exit(0);
