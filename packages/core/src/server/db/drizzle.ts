import { MINUTE_MS } from '@openora/core/contracts';
import { Pool } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';

export type DrizzleDb = NodePgDatabase;
export type DrizzleTx = Parameters<Parameters<DrizzleDb['transaction']>[0]>[0];

const DEFAULT_POOL_MAX = 10;
const DEFAULT_POOL_ACQUIRE_TIMEOUT_MS = 5_000;
const DEFAULT_POOL_IDLE_TIMEOUT_MS = 5 * MINUTE_MS;
const WARM_POOL_CONNECTIONS = 2;

function positiveIntegerEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, got "${raw}"`);
  }
  return value;
}

export type PoolSizeEnv = { env: string; fallback: number };

const MAIN_POOL_SIZE_ENV: PoolSizeEnv = { env: 'DATABASE_POOL_MAX', fallback: DEFAULT_POOL_MAX };

export function createPool(connectionString: string, size: PoolSizeEnv = MAIN_POOL_SIZE_ENV): Pool {
  const max = positiveIntegerEnv(size.env, size.fallback);
  return new Pool({
    connectionString,
    max,
    min: Math.min(WARM_POOL_CONNECTIONS, max),
    idleTimeoutMillis: positiveIntegerEnv(
      'DATABASE_POOL_IDLE_TIMEOUT_MS',
      DEFAULT_POOL_IDLE_TIMEOUT_MS,
    ),
    connectionTimeoutMillis: positiveIntegerEnv(
      'DATABASE_POOL_ACQUIRE_TIMEOUT_MS',
      DEFAULT_POOL_ACQUIRE_TIMEOUT_MS,
    ),
  });
}

export function createDrizzleDb(connectionString?: string): DrizzleDb {
  const url = connectionString ?? process.env['DATABASE_URL'];
  if (!url) {
    throw new Error('DATABASE_URL is required');
  }
  return drizzle(createPool(url), { casing: 'snake_case' });
}
