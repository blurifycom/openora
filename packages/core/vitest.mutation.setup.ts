import { Client } from 'pg';
import { vi } from 'vitest';
import { ADMIN_DATABASE_URL } from './src/testing/admin-database-url';

const WAIT_FOR_TIMEOUT_MS = 15_000;
const waitFor = vi.waitFor;

vi.waitFor = (callback, options) =>
  waitFor(
    callback,
    typeof options === 'number' ? options : { timeout: WAIT_FOR_TIMEOUT_MS, ...options },
  );


const runId = process.env['OPENORA_TEST_RUN_ID'];
if (!runId || !/^[a-z0-9]{1,24}$/.test(runId)) {
  throw new Error('OPENORA_TEST_RUN_ID must be set by the integration global setup');
}
const admin = new Client({ connectionString: ADMIN_DATABASE_URL });
await admin.connect();
try {
  const { rows } = await admin.query<{ datname: string }>(
    `SELECT datname FROM pg_database WHERE datname ~ $1`,
    [`^(test_${runId}_[a-f0-9]{32}|oss_igaming_test_tpl_${runId}_[a-f0-9]{12})$`],
  );
  for (const { datname } of rows) {
    await admin.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
  }
} finally {
  await admin.end();
}
