import { Client } from 'pg';
import { CHAIN_MOVED_TRIGGER } from '../../schema/index.js';
import type { LegacyDateRule } from '../chain/hash-version-at.js';
import { drainAuditOutbox } from '../outbox/drain-audit-outbox.js';
import { AUDIT_MIGRATION_LOCK } from '../shared/audit-migration-lock.js';
import { INSTANCE_SQL } from '../shared/instance-sql.js';
import { BATCH_SIZE, CHAIN_LOCK_SQL } from './copy-chain.js';
import { CopyError } from './copy.errors.js';
import type { CopyHooks } from './copy.types.js';
import { denyInsertSql } from './deny-insert-sql.js';
import { headOf, snapshot } from './head-of.js';
import { refuseRetired, isSplit } from './legacy-state.js';
import { targetUrlOf } from './parse-flags.js';
import { UNMARK_SPLIT_SQL } from './unmark-split-sql.js';
import { verifyChainAt } from './verify-chain-at.js';
import {
  LOCK_TIMEOUT,
  newClient,
  withClients,
  withDb,
  DRAIN_SESSION_OPTIONS,
} from './with-clients.js';

const CLOSED_TRIGGER = 'audit_log_closed';

const DENY_CLOSED_SQL = denyInsertSql(
  CLOSED_TRIGGER,
  'audit_log was drained back into the main database',
);

type DrainOptions = {
  adminUrl: string;
  auditUrl: string;
  shipperUrl?: string;
  legacyDates: LegacyDateRule;
};

async function assertTargetInLegacy(legacy: Client, target: Client): Promise<void> {
  let cursor = '0';
  for (;;) {
    const { rows } = await target.query<{ batch: string; last: string | null }>(
      `SELECT coalesce(json_agg(json_build_object('seq', seq, 'hash', hash) ORDER BY seq), '[]')::text AS batch,
              max(seq)::text AS last
         FROM (SELECT seq, hash FROM audit_log WHERE seq > $1 ORDER BY seq LIMIT ${BATCH_SIZE}) t`,
      [cursor],
    );
    const last = rows[0]?.last;
    if (!last) {
      return;
    }
    const { rows: matched } = await legacy.query<{ matched: string; total: string }>(
      `SELECT count(l.seq)::text AS matched, json_array_length($1::json)::text AS total
         FROM json_to_recordset($1::json) AS r(seq bigint, hash text)
         LEFT JOIN audit_log l ON l.seq = r.seq AND l.hash = r.hash`,
      [rows[0]?.batch],
    );
    if (matched[0]?.matched !== matched[0]?.total) {
      throw new CopyError(
        'the audit database holds rows the main one lacks: after the switch, roll forward only',
      );
    }
    cursor = last;
  }
}

async function assertShipperIdle(main: Client): Promise<void> {
  await main.query('BEGIN');
  try {
    const { rows } = await main.query<{ locked: boolean }>(
      `SELECT pg_try_advisory_xact_lock(hashtext('audit_shipper')) AS locked`,
    );
    if (!rows[0]?.locked) {
      throw new CopyError('a shipper holds the shipper lock: stop every shipper and writer first');
    }
  } finally {
    await main.query('ROLLBACK').catch(() => undefined);
  }
}

async function liftFence(main: Client): Promise<void> {
  await main.query('BEGIN');
  try {
    await main.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
    await main.query(`DROP TRIGGER IF EXISTS ${CHAIN_MOVED_TRIGGER} ON audit_log`);
    await main.query('COMMIT');
  } catch (err) {
    await main.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}

async function closeTarget(legacy: Client, target: Client): Promise<void> {
  await target.query('BEGIN');
  try {
    await target.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
    await target.query(CHAIN_LOCK_SQL);
    await target.query('LOCK TABLE audit_log IN EXCLUSIVE MODE');
    await assertTargetInLegacy(legacy, target);
    for (const statement of DENY_CLOSED_SQL) {
      await target.query(statement);
    }
    await target.query('COMMIT');
  } catch (err) {
    await target.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}

async function assertOutboxEmpty(main: Client): Promise<void> {
  const { rows } = await main.query<{ queued: string }>(
    'SELECT count(*)::text AS queued FROM audit_outbox',
  );
  if (rows[0]?.queued !== '0') {
    throw new CopyError('audit_outbox still holds rows: a writer was not stopped, rerun the drain');
  }
}

async function unmarkSplit(main: Client): Promise<void> {
  await main.query('BEGIN');
  try {
    await main.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
    await main.query('SELECT pg_advisory_xact_lock(hashtext($1))', [AUDIT_MIGRATION_LOCK]);
    await assertOutboxEmpty(main);
    await main.query(UNMARK_SPLIT_SQL);
    await main.query('COMMIT');
  } catch (err) {
    await main.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}

async function rejectedCount(main: Client): Promise<number> {
  const { rows } = await main.query<{ rejected: string }>(
    'SELECT count(*)::text AS rejected FROM audit_outbox_rejected',
  );
  return Number(rows[0]?.rejected ?? 0);
}

async function assertSameInstance(admin: Client, outboxUrl: string): Promise<void> {
  const outbox = newClient(outboxUrl);
  try {
    await outbox.connect();
    const [mine, theirs] = await Promise.all(
      [admin, outbox].map(async (client) => {
        const { rows } = await client.query<{ instance: string }>(INSTANCE_SQL);
        return rows[0]?.instance;
      }),
    );
    if (mine !== theirs) {
      throw new CopyError(
        'AUDIT_SHIPPER_DATABASE_URL and DATABASE_ADMIN_URL reach different servers or databases: point both at the main database',
      );
    }
  } finally {
    await outbox.end().catch(() => undefined);
  }
}

export async function drainOutboxToLegacy(
  { adminUrl, auditUrl, shipperUrl, legacyDates }: DrainOptions,
  { apply }: { apply: boolean },
  hooks: CopyHooks = {},
): Promise<{ queued: number; applied: boolean }> {
  const targetUrl = targetUrlOf(adminUrl, auditUrl);
  return withClients(adminUrl, targetUrl, async (legacy, target) => {
    await refuseRetired(legacy);
    const outboxUrl = (await isSplit(legacy)) ? shipperUrl : adminUrl;
    if (!outboxUrl) {
      throw new CopyError('the main database is split: set AUDIT_SHIPPER_DATABASE_URL');
    }
    await assertSameInstance(legacy, outboxUrl);
    const { rows } = await legacy.query<{ queued: string }>(
      'SELECT count(*)::text AS queued FROM audit_outbox',
    );
    const queued = Number(rows[0]?.queued ?? 0);
    if (!apply) {
      await assertTargetInLegacy(legacy, target);
      return { queued, applied: false };
    }
    await assertShipperIdle(legacy);
    await closeTarget(legacy, target);
    const rejectedBefore = await rejectedCount(legacy);
    await hooks.duringDrain?.();
    const head = await headOf(legacy);
    const anchor = head && { fromSeq: Number(head.seq), fromHash: head.hash };
    await liftFence(legacy);
    await hooks.afterFenceLift?.();
    await withDb(
      outboxUrl,
      (outbox) =>
        withDb(adminUrl, (chain) => drainAuditOutbox(outbox, chain), DRAIN_SESSION_OPTIONS),
      DRAIN_SESSION_OPTIONS,
    );
    await hooks.afterDrain?.();
    const rejectedNow = await rejectedCount(legacy);
    if (rejectedNow > rejectedBefore) {
      throw new CopyError(
        `${rejectedNow - rejectedBefore} outbox rows rejected during drain; inspect audit_outbox_rejected`,
      );
    }
    await assertTargetInLegacy(legacy, target);
    await snapshot('main', legacy);
    await snapshot('audit', target);
    await verifyChainAt(adminUrl, anchor, 'main', legacyDates);
    await unmarkSplit(legacy);
    return { queued, applied: true };
  });
}
