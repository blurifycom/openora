import { resolve } from 'node:path';

const LOOPBACK = new Set(['127.0.0.1', 'localhost']);

const env = (name: string, fallback: string): string => process.env[name] ?? fallback;
const count = (name: string, fallback: number): number => Number(env(name, String(fallback)));

export const POSTGRES_CONTAINER = 'oo-stress-pg';
export const CONTAINER_LABEL = 'openora-stress=1';
export const REDIS_IMAGE = 'valkey/valkey:9.1-alpine';
export const POSTGRES_PORT = 5436;
export const REDIS_PORT = 6382;

export const ADMIN_URL = env(
  'STRESS_DATABASE_ADMIN_URL',
  `postgres://postgres:postgres@127.0.0.1:${POSTGRES_PORT}/postgres`,
);
export const REDIS_URL = `redis://127.0.0.1:${REDIS_PORT}/0`;
export const PORT = count('STRESS_PORT', 3101);
export const BASE_URL = `http://127.0.0.1:${PORT}`;
export const REPO_ROOT = resolve(import.meta.dirname, '../../..');
export const OUTPUT_DIR = resolve(import.meta.dirname, '../output');
export const PLAYERS_FILE = resolve(OUTPUT_DIR, 'players.json');

export const PLAYER_PASSWORD = 'password1234';
export const ADMIN = { email: 'admin@oss.dev', password: PLAYER_PASSWORD, name: 'Platform Admin' };
export const OPENING_BALANCE = '1000000';

export const VOLUME = {
  players: count('STRESS_PLAYERS', 300),
  fillerPlayers: count('STRESS_FILLER_PLAYERS', 20_000),
  games: count('STRESS_GAMES', 3000),
  rounds: count('STRESS_ROUNDS', 500_000),
  outboxRows: count('STRESS_OUTBOX_ROWS', 500_000),
  notifications: count('STRESS_NOTIFICATIONS', 100_000),
} as const;

export function databaseUrl(database: string): string {
  return Object.assign(new URL(ADMIN_URL), { pathname: `/${database}` }).toString();
}

export function assertLocal(): void {
  if (!LOOPBACK.has(new URL(ADMIN_URL).hostname)) {
    throw new Error('stress tests only run against a loopback database');
  }
}
