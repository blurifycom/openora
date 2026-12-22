import { Client } from 'pg';
import { createClient } from 'redis';
import { adminUrl } from './db.js';

const BASE_URL = process.env['TEST_REDIS_URL'] ?? 'redis://localhost:6380';
const INFRA_HINT = 'integration tests need postgres and redis - run `docker compose up -d`';

const DATABASES = [15, 14, 13, 12, 11, 10, 9, 8];
const LEASE_TIMEOUT_MS = 45_000;
const LEASE_RETRY_MS = 100;

function urlFor(database: number): string {
  const url = new URL(BASE_URL);
  url.pathname = `/${database}`;
  return url.toString();
}

async function leaseDatabase(lease: Client): Promise<number> {
  const deadline = Date.now() + LEASE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    for (const database of DATABASES) {
      const { rows } = await lease.query<{ leased: boolean }>(
        'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS leased',
        [`integration-redis:${new URL(BASE_URL).host}/${database}`],
      );
      if (rows[0]?.leased) {
        return database;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, LEASE_RETRY_MS));
  }
  throw new Error(`no free test redis database within ${LEASE_TIMEOUT_MS}ms`);
}

export type TestRedisDatabase = {
  url: string;
  database: number;
  release: () => Promise<void>;
};

export async function acquireTestRedisDatabase(): Promise<TestRedisDatabase> {
  const lease = new Client({ connectionString: adminUrl(), connectionTimeoutMillis: 5000 });
  try {
    await lease.connect();
    const database = await leaseDatabase(lease);
    const client = createClient({
      url: BASE_URL,
      database,
      socket: { reconnectStrategy: false, connectTimeout: 3000 },
    });
    client.on('error', () => undefined);
    await client.connect();
    await client.flushDb();

    return {
      url: urlFor(database),
      database,
      async release(): Promise<void> {
        try {
          await client.flushDb();
          await client.quit();
        } finally {
          await lease.end();
        }
      },
    };
  } catch (err) {
    await lease.end();
    throw new Error(INFRA_HINT, { cause: err });
  }
}
