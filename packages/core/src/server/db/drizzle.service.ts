import {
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

export class DrizzleService {
  private readonly pools: Pool[];
  private readonly unregisterPoolMetrics: () => void;
  private readonly primaryUrl: string;
  private probePool: Pool | undefined;
  private disposed = false;
  readonly db: NodePgDatabase;
  readonly replica: NodePgDatabase;

  constructor(
    url?: string,
    { poolSize, poolName = 'main' }: { poolSize?: PoolSizeEnv; poolName?: string } = {},
  ) {
    const primaryUrl = url ?? process.env['DATABASE_URL'];
    if (!primaryUrl) {
      throw new Error('DATABASE_URL is required');
    }
    this.primaryUrl = primaryUrl;
    const replicaUrls = url ? [] : parseReplicaUrls(process.env['DATABASE_REPLICA_URLS']);

    this.pools = [primaryUrl, ...replicaUrls].map((pooled) => openPool(pooled, poolSize));
    this.unregisterPoolMetrics = registerDbPoolMetrics(() =>
      this.pools.map((pool, index): [string, Pool] => [
        index === 0 ? poolName : `${poolName}-replica-${index}`,
        pool,
      ]),
    );
    const [primary, ...replicas] = this.pools.map((pool) =>
      drizzle(pool, { casing: 'snake_case' }),
    );
    this.db = primary;
    this.replica = isNonEmpty(replicas) ? withReplicas(primary, replicas) : primary;
  }

  async ping(timeoutMs: number): Promise<void> {
    if (this.disposed) {
      throw new Error('database service is disposed');
    }
    this.probePool ??= openProbePool(this.primaryUrl, timeoutMs);
    await this.probePool.query('select 1');
  }

  async dispose(): Promise<void> {
    this.unregisterPoolMetrics();
    this.disposed = true;
    const pools = this.probePool ? [...this.pools, this.probePool] : this.pools;
    await Promise.all(pools.map((pool) => pool.end()));
  }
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
