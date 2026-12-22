import {
  createCell,
  createSealedToken,
  createToken,
  type SealedToken,
  type Token,
} from '@openora/core/contracts';
import { Pool } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { createPool, type PoolSizeEnv } from './drizzle.js';
import { withReplicas } from 'drizzle-orm/pg-core';
import { createLogger } from '../kernel/logger.js';
import { registerDbPoolMetrics } from '../observability/db-pool-metrics.js';

export const DRIZZLE: Token<DrizzleService> = createToken('DRIZZLE');

export const AUDIT_DRIZZLE: SealedToken<DrizzleService> =
  createSealedToken<DrizzleService>('AUDIT_DRIZZLE');

export const AUDIT_SHIPPER_DRIZZLE: SealedToken<DrizzleService> =
  createSealedToken<DrizzleService>('AUDIT_SHIPPER_DRIZZLE');

export type DrizzleService = ReturnType<typeof createDrizzleService>;

export function createDrizzleService(
  url?: string,
  { poolSize, poolName = 'main' }: { poolSize?: PoolSizeEnv; poolName?: string } = {},
) {
  const primaryUrl = url ?? process.env['DATABASE_URL'];
  if (!primaryUrl) {
    throw new Error('DATABASE_URL is required');
  }
  const replicaUrls = url ? [] : parseReplicaUrls(process.env['DATABASE_REPLICA_URLS']);

  const pools = [primaryUrl, ...replicaUrls].map((pooled) => openPool(pooled, poolSize));
  const unregisterPoolMetrics = registerDbPoolMetrics(() =>
    pools.map((pool, index): [string, Pool] => [
      index === 0 ? poolName : `${poolName}-replica-${index}`,
      pool,
    ]),
  );
  const [primary, ...replicas] = pools.map((pool) => drizzle(pool, { casing: 'snake_case' }));
  const probe = createCell<{ pool: Pool | undefined; disposed: boolean }>({
    pool: undefined,
    disposed: false,
  });

  return {
    db: primary as NodePgDatabase,
    replica: (isNonEmpty(replicas) ? withReplicas(primary, replicas) : primary) as NodePgDatabase,

    async ping(timeoutMs: number): Promise<void> {
      if (probe.get().disposed) {
        throw new Error('database service is disposed');
      }
      const pool = probe.get().pool ?? openProbePool(primaryUrl, timeoutMs);
      probe.update((state) => ({ ...state, pool }));
      await pool.query('select 1');
    },

    async dispose(): Promise<void> {
      unregisterPoolMetrics();
      probe.update((state) => ({ ...state, disposed: true }));
      const probePool = probe.get().pool;
      await Promise.all((probePool ? [...pools, probePool] : pools).map((pool) => pool.end()));
    },
  };
}

function openPool(connectionString: string, poolSize?: PoolSizeEnv): Pool {
  const pool = createPool(connectionString, poolSize);
  pool.on('error', (err) => {
    createLogger('db').error({ err }, 'idle database pool connection error');
  });
  return pool;
}

function openProbePool(connectionString: string, timeoutMs: number): Pool {
  const pool = new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: timeoutMs,
    query_timeout: timeoutMs,
    allowExitOnIdle: true,
  });
  pool.on('error', (err) => {
    createLogger('db').warn({ err }, 'idle readiness probe connection error');
  });
  return pool;
}

function parseReplicaUrls(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function isNonEmpty<T>(items: T[]): items is [T, ...T[]] {
  return items.length > 0;
}
