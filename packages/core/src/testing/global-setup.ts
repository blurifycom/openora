import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { applyTestMigrations } from './migrate-test-db.js';
import {
  adminDatabaseUrl,
  redisUrlForWorker,
  testDatabasePrefix,
  testDatabaseUrl,
} from './real-infra.js';

export default async function setup(): Promise<() => Promise<void>> {
  process.env['OPENORA_TEST_RUN_ID'] ??= randomUUID().replaceAll('-', '').slice(0, 8);
  const prefix = testDatabasePrefix();
  const template = `${prefix}tpl`;
  redisUrlForWorker();
  const admin = new Pool({ connectionString: adminDatabaseUrl(), connectionTimeoutMillis: 5000 });

  async function teardown(): Promise<void> {
    try {
      const { rows } = await admin.query<{ datname: string }>(
        `SELECT datname FROM pg_database WHERE datname ~ $1`,
        [`^${prefix}(tpl|[a-f0-9]{32})$`],
      );
      for (const { datname } of rows) {
        await admin.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
      }
    } finally {
      await admin.end();
    }
  }

  try {
    await admin.query(`CREATE DATABASE "${template}"`);
  } catch (error) {
    await admin.end();
    throw error;
  }
  try {
    await applyTestMigrations(testDatabaseUrl(template));
  } catch (error) {
    await teardown();
    throw error;
  }
  return teardown;
}
