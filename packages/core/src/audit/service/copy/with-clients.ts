import { drizzle } from 'drizzle-orm/node-postgres';
import { Client, Pool } from 'pg';
import type { DrizzleDb } from '@openora/core/server';

export const LOCK_TIMEOUT = '5s';

export const DRAIN_SESSION_OPTIONS = '-c lock_timeout=5s -c statement_timeout=60s';

export function newClient(url: string): Client {
  const client = new Client({ connectionString: url, application_name: 'openora-audit-copy' });
  client.on('error', () => undefined);
  return client;
}

export async function withClients<T>(
  firstUrl: string,
  secondUrl: string,
  fn: (first: Client, second: Client) => Promise<T>,
): Promise<T> {
  const first = newClient(firstUrl);
  const second = newClient(secondUrl);
  try {
    for (const client of [first, second]) {
      await client.connect();
      await client.query(`SET TIME ZONE 'UTC'`);
    }
    return await fn(first, second);
  } finally {
    await first.end().catch(() => undefined);
    await second.end().catch(() => undefined);
  }
}

export async function withClient<T>(url: string, fn: (client: Client) => Promise<T>): Promise<T> {
  const client = newClient(url);
  try {
    await client.connect();
    return await fn(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

export async function withDb<T>(
  url: string,
  fn: (db: DrizzleDb) => Promise<T>,
  options?: string,
): Promise<T> {
  const pool = new Pool({ connectionString: url, max: 2, options });
  pool.on('error', () => undefined);
  try {
    return await fn(drizzle(pool, { casing: 'snake_case' }));
  } finally {
    await pool.end().catch(() => undefined);
  }
}
