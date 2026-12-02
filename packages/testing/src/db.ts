import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { applyTestMigrations } from '@openora/core/testing';

const DEFAULT_TEST_URL = 'postgres://postgres:postgres@localhost:5434/oss_igaming_test';

export async function applyMigrations(url: string): Promise<void> {
  await applyTestMigrations(url);
}

const TEMPLATE_PREFIX = 'oss_igaming_test_tpl';

function testRunId(): string {
  const id = process.env['OPENORA_TEST_RUN_ID'];
  if (!id) {
    throw new Error('OPENORA_TEST_RUN_ID is not set - this tier requires its global setup');
  }
  return id;
}

export const templateDatabase = (): string => `${TEMPLATE_PREFIX}_${testRunId()}`;

const testUrl = () => process.env['TEST_DATABASE_URL'] ?? DEFAULT_TEST_URL;

export function urlForDatabase(database: string): string {
  const url = new URL(testUrl());
  url.pathname = `/${database}`;
  return url.toString();
}

export const adminUrl = (): string => urlForDatabase('postgres');

export type TestDb = {
  url: string;
  dispose(): Promise<void>;
};

export async function setupTestDb(): Promise<TestDb> {
  const template = templateDatabase();
  const database = `${template}_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const admin = new Pool({ connectionString: adminUrl(), connectionTimeoutMillis: 5000 });
  try {
    await admin.query(`CREATE DATABASE "${database}" TEMPLATE "${template}"`);
  } finally {
    await admin.end();
  }

  const url = urlForDatabase(database);
  const pool = new Pool({ connectionString: url });

  return {
    url,
    async dispose() {
      await pool.end();
    },
  };
}
