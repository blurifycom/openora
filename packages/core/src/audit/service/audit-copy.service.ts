import { parseArgs } from 'node:util';
import { Client, Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { DrizzleDb } from '@openora/core/server';
import {
  CHAIN_MOVED_TRIGGER,
  CHAIN_SPLIT_SQL,
  HASH_EPOCH_PRESENT_SQL,
  HASH_VERSION,
} from '../schema/index.js';
import { AUDIT_MIGRATIONS_TABLE, databaseOf, withDatabase } from '../migrate.js';
import { AUDIT_MIGRATION_LOCK, INSTANCE_SQL, UNMARK_SPLIT_SQL } from './audit-split.service.js';
import {
  verifyAuditChain,
  type AuditChainAnchor,
  type AuditChainVerdict,
  type LegacyDateRule,
} from './audit.service.js';
import { drainAuditOutbox } from './audit-shipper.service.js';

const BATCH_SIZE = 1000;
const LOCK_TIMEOUT = '5s';
const CLOSED_TRIGGER = 'audit_log_closed';
const DRAIN_SESSION_OPTIONS = '-c lock_timeout=5s -c statement_timeout=60s';
const USAGE =
  'usage: openora-audit-copy [--apply] [--fence | --drain-outbox | --retire | --seal-hash-epochs] [--legacy-dates-before-seq <seq>]';

const CHAIN_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtext('audit_log'))`;

const COLUMNS_SQL = `SELECT a.attname || ' ' || format_type(a.atttypid, a.atttypmod) AS col
  FROM pg_attribute a
 WHERE a.attrelid = to_regclass('public.audit_log') AND a.attnum > 0 AND NOT a.attisdropped
 ORDER BY a.attnum`;

const denyInsertSql = (trigger: string, message: string) => [
  `CREATE OR REPLACE FUNCTION ${trigger}_deny() RETURNS trigger
     LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
     BEGIN
       RAISE EXCEPTION '${message}: % is not permitted here', TG_OP;
     END;
     $$`,
  `CREATE OR REPLACE TRIGGER ${trigger}
     BEFORE INSERT ON audit_log
     FOR EACH STATEMENT EXECUTE FUNCTION ${trigger}_deny()`,
  `ALTER TABLE audit_log ENABLE ALWAYS TRIGGER ${trigger}`,
];

const DENY_MOVED_SQL = denyInsertSql(CHAIN_MOVED_TRIGGER, 'audit_log moved to its own database');

const LEGACY_STATE_SQL = `SELECT to_regclass('public.audit_log') IS NOT NULL AS present,
       EXISTS (SELECT 1 FROM pg_trigger
                WHERE tgrelid = to_regclass('public.audit_log')
                  AND tgname = '${CHAIN_MOVED_TRIGGER}' AND tgenabled = 'A') AS fenced`;

const digestSql = (rows: string) =>
  `SELECT max(seq)::text AS last, count(*)::text AS count,
          md5(coalesce(string_agg(t::text, E'\\n' ORDER BY t.seq), '')) AS digest
     FROM (${rows}) t`;

const EPOCHS_SQL = `SELECT version, from_seq::text AS "fromSeq" FROM audit_hash_epoch ORDER BY from_seq`;
const INSERT_EPOCH_SQL = 'INSERT INTO audit_hash_epoch (version, from_seq) VALUES ($1, $2)';

const RETIRE_SQL = [
  'DROP TABLE audit_log',
  'DROP TABLE IF EXISTS audit_hash_epoch',
  'DROP FUNCTION IF EXISTS audit_hash_epoch_in_order()',
  'DROP FUNCTION IF EXISTS audit_outbox_entry_chained(uuid, jsonb)',
  `DROP FUNCTION IF EXISTS ${CHAIN_MOVED_TRIGGER}_deny()`,
  'DROP TYPE IF EXISTS audit_actor_type',
  `DROP TABLE IF EXISTS ${AUDIT_MIGRATIONS_TABLE}`,
];

const RETIRED =
  'the main audit_log was retired: the audit database holds the only copy of the chain';
const DENY_CLOSED_SQL = denyInsertSql(
  CLOSED_TRIGGER,
  'audit_log was drained back into the main database',
);

type Head = { seq: string; hash: string };
type Epoch = { version: number; fromSeq: string };

type CopyOptions = {
  adminUrl: string;
  auditUrl: string;
  apply: boolean;
  legacyDates: LegacyDateRule;
};
type DrainOptions = {
  adminUrl: string;
  auditUrl: string;
  shipperUrl?: string;
  legacyDates: LegacyDateRule;
};
type CopyReport = { copied: number; applied: boolean };
type LegacyState = { present: boolean; fenced: boolean };
type Digest = { last: string | null; count: string; digest: string };
export type CopyHooks = {
  afterCopy?: () => Promise<void>;
  duringDrain?: () => Promise<void>;
  afterFenceLift?: () => Promise<void>;
  afterDrain?: () => Promise<void>;
  beforeRetireLock?: () => Promise<void>;
  beforeRetire?: () => Promise<void>;
  beforeSeal?: () => Promise<void>;
};

class CopyError extends Error {}

const say = (line: string) => process.stdout.write(`${line}\n`);

function newClient(url: string): Client {
  const client = new Client({ connectionString: url, application_name: 'openora-audit-copy' });
  client.on('error', () => undefined);
  return client;
}

async function withClients<T>(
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

async function withClient<T>(url: string, fn: (client: Client) => Promise<T>): Promise<T> {
  const client = newClient(url);
  try {
    await client.connect();
    return await fn(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function withDb<T>(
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

export function targetUrlOf(adminUrl: string, auditUrl: string): string {
  const database = databaseOf(auditUrl);
  if (database === databaseOf(adminUrl)) {
    throw new CopyError('AUDIT_DATABASE_URL must name a database other than the main one');
  }
  return withDatabase(adminUrl, database);
}

async function headOf(db: Client): Promise<Head | undefined> {
  const { rows } = await db.query<Head>(
    'SELECT seq::text AS seq, hash FROM audit_log ORDER BY audit_log.seq DESC LIMIT 1',
  );
  return rows[0];
}

async function snapshot(label: string, db: Client): Promise<void> {
  const head = await headOf(db);
  const { rows } = await db.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM audit_log',
  );
  say(`${label}: rows=${rows[0]?.count} head=${head ? `${head.seq}:${head.hash}` : 'none'}`);
}

async function epochsOf(db: Client): Promise<Epoch[]> {
  const { rows } = await db.query<{ present: boolean }>(HASH_EPOCH_PRESENT_SQL);
  if (!rows[0]?.present) {
    return [];
  }
  return (await db.query<Epoch>(EPOCHS_SQL)).rows;
}

const epochText = (epochs: readonly { version: number; fromSeq: number | string }[]) =>
  epochs.map(({ version, fromSeq }) => `v${version} from seq ${fromSeq}`).join(', ');

async function epochGap(
  source: Client,
  target: Client,
): Promise<{ missing: Epoch[]; extra: Epoch[] }> {
  const [from, to] = [await epochsOf(source), await epochsOf(target)];
  const diverged = from.some((epoch, index) => {
    const copy = to[index];
    return copy !== undefined && (copy.version !== epoch.version || copy.fromSeq !== epoch.fromSeq);
  });
  if (diverged) {
    throw new CopyError(
      `audit_hash_epoch differs in the source (${epochText(from)}) and the target (${epochText(to)})`,
    );
  }
  return { missing: from.slice(to.length), extra: to.slice(from.length) };
}

async function isSplit(main: Client): Promise<boolean> {
  const { rows } = await main.query<{ split: boolean }>(CHAIN_SPLIT_SQL);
  return rows[0]?.split ?? false;
}

async function assertSplit(main: Client): Promise<void> {
  if (!(await isSplit(main))) {
    throw new CopyError(
      'the main database is not split: run migrate with AUDIT_DATABASE_URL and AUDIT_SHIPPER_DATABASE_URL first',
    );
  }
}

async function legacyState(main: Client): Promise<LegacyState> {
  const { rows } = await main.query<LegacyState>(LEGACY_STATE_SQL);
  return rows[0] ?? { present: false, fenced: false };
}

async function refuseRetired(main: Client): Promise<void> {
  if (!(await legacyState(main)).present) {
    throw new CopyError(`${RETIRED}: nothing to copy, fence or drain`);
  }
}

async function columnsOf(db: Client, side: string): Promise<string[]> {
  const { rows } = await db.query<{ col: string }>(COLUMNS_SQL);
  if (rows.length === 0) {
    throw new CopyError(
      side === 'target'
        ? 'the target has no audit_log: run migrate with AUDIT_DATABASE_URL first'
        : 'the source has no audit_log',
    );
  }
  return rows.map(({ col }) => col);
}

async function assertSameShape(source: Client, target: Client): Promise<void> {
  const [sourceColumns, targetColumns] = [
    await columnsOf(source, 'source'),
    await columnsOf(target, 'target'),
  ];
  if (sourceColumns.join(',') !== targetColumns.join(',')) {
    throw new CopyError('audit_log has different columns in the source and the target');
  }
}

async function assertInSource(source: Client, head: Head): Promise<void> {
  const { rows } = await source.query<{ hash: string }>(
    'SELECT hash FROM audit_log WHERE seq = $1',
    [head.seq],
  );
  if (rows[0]?.hash !== head.hash) {
    throw new CopyError(`target diverged from source at seq ${head.seq}`);
  }
}

async function copyStep(source: Client, target: Client): Promise<number> {
  await target.query(CHAIN_LOCK_SQL);
  const { missing, extra } = await epochGap(source, target);
  for (const epoch of missing) {
    await target.query(INSERT_EPOCH_SQL, [epoch.version, epoch.fromSeq]);
  }
  const head = await headOf(target);
  if (head) {
    await assertInSource(source, head);
  }
  const { rows } = await source.query<{ batch: string }>(
    `SELECT coalesce(json_agg(t ORDER BY seq), '[]')::text AS batch
       FROM (SELECT * FROM audit_log WHERE seq > $1 ORDER BY seq LIMIT ${BATCH_SIZE}) t`,
    [head?.seq ?? '0'],
  );
  if (extra.length > 0 && rows[0]?.batch !== '[]') {
    throw new CopyError(
      `the audit database records hash epochs the main audit_log lacks (${epochText(extra)}): copy nothing into a sealed chain; seal the main database with --seal-hash-epochs before splitting it again`,
    );
  }
  const { rowCount } = await target.query(
    'INSERT INTO audit_log SELECT * FROM json_populate_recordset(null::audit_log, $1::json)',
    [rows[0]?.batch ?? '[]'],
  );
  const copied = rowCount ?? 0;
  if (copied > 0) {
    await target.query(
      `SELECT setval(pg_get_serial_sequence('audit_log', 'seq'), (SELECT max(seq) FROM audit_log))`,
    );
  }
  return copied;
}

async function copyBatches(source: Client, target: Client): Promise<number> {
  let total = 0;
  for (;;) {
    await target.query('BEGIN');
    let copied: number;
    try {
      await target.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
      copied = await copyStep(source, target);
      await target.query('COMMIT');
    } catch (err) {
      await target.query('ROLLBACK').catch(() => undefined);
      throw err;
    }
    total += copied;
    if (copied < BATCH_SIZE) {
      return total;
    }
  }
}

async function pendingCount(source: Client, head: Head | undefined): Promise<number> {
  if (head) {
    await assertInSource(source, head);
  }
  const { rows } = await source.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM audit_log WHERE seq > $1',
    [head?.seq ?? '0'],
  );
  return Number(rows[0]?.count ?? 0);
}

async function assertCaughtUp(source: Client, target: Client, complete: boolean): Promise<void> {
  const head = await headOf(target);
  const { rows: s } = await source.query<{ count: string; head: string | null }>(
    'SELECT count(*) FILTER (WHERE seq <= $1)::text AS count, max(seq)::text AS head FROM audit_log',
    [head?.seq ?? '0'],
  );
  const { rows: t } = await target.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM audit_log',
  );
  if (s[0]?.count !== t[0]?.count) {
    throw new CopyError('the target and the source hold a different number of rows');
  }
  if (complete && (s[0]?.head ?? null) !== (head?.seq ?? null)) {
    throw new CopyError('the target is behind the source after the copy');
  }
}

async function transfer(
  source: Client,
  target: Client,
  { apply, complete }: { apply: boolean; complete: boolean },
): Promise<{ copied: number; anchor: AuditChainAnchor | undefined }> {
  await assertSameShape(source, target);
  const before = await headOf(target);
  const anchor = before && { fromSeq: Number(before.seq), fromHash: before.hash };
  if (!apply) {
    return { copied: await pendingCount(source, before), anchor };
  }
  const copied = await copyBatches(source, target);
  await assertCaughtUp(source, target, complete);
  return { copied, anchor };
}

async function verifyChainAt(
  url: string,
  anchor: AuditChainAnchor | undefined,
  label: string,
  legacyDates: LegacyDateRule,
): Promise<void> {
  const verdict = await withDb(url, (db) => verifyAuditChain(db, anchor, legacyDates));
  const from = anchor ? `from seq ${anchor.fromSeq}` : 'full chain';
  const legacy = legacyRuleText(verdict, legacyDates);
  if (!verdict.valid) {
    say(`verify ${label}: broken at seq ${verdict.firstBrokenSeq} (${from}, ${legacy})`);
    throw new CopyError(`the chain is broken at seq ${verdict.firstBrokenSeq}`);
  }
  say(`verify ${label}: valid (${from}, ${legacy})`);
}

function legacyRuleText(verdict: AuditChainVerdict, legacyDates: LegacyDateRule): string {
  if (verdict.hashEpochs.length > 0) {
    return `hash epochs ${epochText(verdict.hashEpochs)}, ${verdict.legacyDateRows} rows by the legacy date rule`;
  }
  return legacyDates.beforeSeq === undefined
    ? 'legacy date rule off'
    : `${verdict.legacyDateRows} rows before seq ${legacyDates.beforeSeq} by the legacy date rule`;
}

async function copyChain({
  adminUrl,
  auditUrl,
  apply,
  legacyDates,
}: CopyOptions): Promise<CopyReport> {
  const targetUrl = targetUrlOf(adminUrl, auditUrl);
  return withClients(adminUrl, targetUrl, async (source, target) => {
    await refuseRetired(source);
    const { copied, anchor } = await transfer(source, target, { apply, complete: false });
    if (apply) {
      await snapshot('source', source);
      await snapshot('target', target);
      await verifyChainAt(targetUrl, anchor, 'target', legacyDates);
    }
    return { copied, applied: apply };
  });
}

async function fenceChain(
  { adminUrl, auditUrl, apply, legacyDates }: CopyOptions,
  hooks: CopyHooks = {},
): Promise<CopyReport> {
  const targetUrl = targetUrlOf(adminUrl, auditUrl);
  return withClients(adminUrl, targetUrl, async (main, target) => {
    await assertSplit(main);
    await refuseRetired(main);
    if (!apply) {
      const { copied } = await transfer(main, target, { apply: false, complete: true });
      return { copied, applied: false };
    }
    const before = await headOf(target);
    const anchor = before && { fromSeq: Number(before.seq), fromHash: before.hash };
    await verifyChainAt(targetUrl, undefined, 'target before lock', legacyDates);
    await main.query('BEGIN');
    try {
      await main.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
      await main.query(CHAIN_LOCK_SQL);
      await main.query('LOCK TABLE audit_log IN EXCLUSIVE MODE');
      const { copied } = await transfer(main, target, { apply: true, complete: true });
      await hooks.afterCopy?.();
      await snapshot('source', main);
      await snapshot('target', target);
      await verifyChainAt(targetUrl, anchor, 'target', legacyDates);
      for (const statement of DENY_MOVED_SQL) {
        await main.query(statement);
      }
      await main.query('COMMIT');
      return { copied, applied: true };
    } catch (err) {
      await main.query('ROLLBACK').catch(() => undefined);
      throw err;
    }
  });
}

async function assertLegacyCopied(main: Client, target: Client): Promise<number> {
  await assertSameShape(main, target);
  if ((await epochGap(main, target)).missing.length > 0) {
    throw new CopyError(
      'the audit database lacks hash epochs of the main audit_log: run openora-audit-copy --apply first',
    );
  }
  let cursor = '0';
  let rows = 0;
  for (;;) {
    const { rows: source } = await main.query<Digest>(
      digestSql(`SELECT * FROM audit_log WHERE seq > $1 ORDER BY seq LIMIT ${BATCH_SIZE}`),
      [cursor],
    );
    const last = source[0]?.last;
    if (!last) {
      return rows;
    }
    const { rows: copy } = await target.query<Digest>(
      digestSql('SELECT * FROM audit_log WHERE seq > $1 AND seq <= $2'),
      [cursor, last],
    );
    if (copy[0]?.digest !== source[0]?.digest) {
      throw new CopyError(
        `the audit database does not hold the main audit_log rows after seq ${cursor} up to ${last} as they are: retire nothing, compare both chains`,
      );
    }
    rows += Number(source[0]?.count);
    cursor = last;
  }
}

async function retireLegacy(
  { adminUrl, auditUrl, apply, legacyDates }: CopyOptions,
  hooks: CopyHooks = {},
): Promise<number> {
  const targetUrl = targetUrlOf(adminUrl, auditUrl);
  return withClients(adminUrl, targetUrl, async (main, target) => {
    await assertSplit(main);
    const state = await legacyState(main);
    if (!state.present) {
      say('main audit_log: already retired');
      return 0;
    }
    if (!state.fenced) {
      throw new CopyError(
        'the main audit_log is not fenced: run openora-audit-copy --fence --apply first',
      );
    }
    if (!apply) {
      return assertLegacyCopied(main, target);
    }
    await verifyChainAt(targetUrl, undefined, 'audit', legacyDates);
    await main.query('BEGIN');
    try {
      await hooks.beforeRetireLock?.();
      await main.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
      await main.query('SELECT pg_advisory_xact_lock(hashtext($1))', [AUDIT_MIGRATION_LOCK]);
      await main.query(CHAIN_LOCK_SQL);
      await main.query('LOCK TABLE audit_log IN EXCLUSIVE MODE');
      await assertSplit(main);
      if (!(await legacyState(main)).fenced) {
        throw new CopyError('the main audit_log lost its fence: fence it again before retiring');
      }
      await hooks.beforeRetire?.();
      const retired = await assertLegacyCopied(main, target);
      await snapshot('main', main);
      await snapshot('audit', target);
      for (const statement of RETIRE_SQL) {
        await main.query(statement);
      }
      await main.query('COMMIT');
      return retired;
    } catch (err) {
      await main.query('ROLLBACK').catch(() => undefined);
      throw err;
    }
  });
}

type SealOptions = {
  adminUrl: string;
  auditUrl: string | undefined;
  apply: boolean;
  legacyDates: LegacyDateRule;
};
type Seal = { fromSeq: number; applied: boolean; legacy: string };

async function legacyScan(
  url: string,
  anchor: AuditChainAnchor | undefined,
  legacyDates: LegacyDateRule,
): Promise<AuditChainVerdict> {
  const verdict = await withDb(url, (db) => verifyAuditChain(db, anchor, legacyDates));
  if (!verdict.valid) {
    throw new CopyError(
      `the chain is broken at seq ${verdict.firstBrokenSeq}: seal nothing, ${
        legacyDates.beforeSeq === undefined
          ? 'pass --legacy-dates-before-seq if rows before the date fix remain, else repair the chain first'
          : 'repair the chain first'
      }`,
    );
  }
  return verdict;
}

async function chainUrlOf(adminUrl: string, auditUrl: string | undefined): Promise<string> {
  return withClient(adminUrl, async (main) => {
    if (!(await isSplit(main))) {
      return adminUrl;
    }
    if (!auditUrl) {
      throw new CopyError(
        'AUDIT_DATABASE_URL is required: the chain lives in a database of its own',
      );
    }
    const targetUrl = targetUrlOf(adminUrl, auditUrl);
    const state = await legacyState(main);
    if (!state.present) {
      return targetUrl;
    }
    if (!state.fenced) {
      throw new CopyError(
        'the main audit_log is not fenced: run openora-audit-copy --apply --fence before sealing',
      );
    }
    const head = await headOf(main);
    if (head && !(await withClient(targetUrl, (audit) => holdsHead(audit, head)))) {
      throw new CopyError(
        `the audit database lacks seq ${head.seq} of the fenced main audit_log: run openora-audit-copy --apply --fence before sealing`,
      );
    }
    return targetUrl;
  });
}

async function holdsHead(db: Client, head: Head): Promise<boolean> {
  const { rows } = await db.query<{ hash: string }>('SELECT hash FROM audit_log WHERE seq = $1', [
    head.seq,
  ]);
  return rows[0]?.hash === head.hash;
}

async function sealHashEpochs(
  { adminUrl, auditUrl, apply, legacyDates }: SealOptions,
  hooks: CopyHooks = {},
): Promise<Seal | undefined> {
  const chainUrl = await chainUrlOf(adminUrl, auditUrl);
  return withClient(chainUrl, async (chain) => {
    const sealed = await epochsOf(chain);
    if (sealed.length > 0) {
      say(`hash epochs: sealed already (${epochText(sealed)})`);
      return undefined;
    }
    const head = await headOf(chain);
    const scan = await legacyScan(chainUrl, undefined, legacyDates);
    const legacy = legacyRuleText(scan, legacyDates);
    if (!apply) {
      return { fromSeq: (scan.lastLegacyDateSeq ?? 0) + 1, applied: false, legacy };
    }
    await chain.query('BEGIN');
    try {
      await chain.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
      await chain.query(CHAIN_LOCK_SQL);
      await hooks.beforeSeal?.();
      if ((await epochsOf(chain)).length > 0) {
        throw new CopyError(
          'audit_hash_epoch was written while sealing: run --seal-hash-epochs again',
        );
      }
      const since = await legacyScan(
        chainUrl,
        head && { fromSeq: Number(head.seq), fromHash: head.hash },
        legacyDates,
      );
      const fromSeq = (since.lastLegacyDateSeq ?? scan.lastLegacyDateSeq ?? 0) + 1;
      await chain.query(INSERT_EPOCH_SQL, [HASH_VERSION, fromSeq]);
      await chain.query('COMMIT');
      return { fromSeq, applied: true, legacy };
    } catch (err) {
      await chain.query('ROLLBACK').catch(() => undefined);
      throw err;
    }
  });
}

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

async function drainOutboxToLegacy(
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

export function required(env: Record<string, string | undefined>, key: string): string {
  const value = env[key];
  if (!value) {
    throw new CopyError(`${key} is required`);
  }
  return value;
}

type Flags = {
  apply: boolean;
  fence: boolean;
  drain: boolean;
  retire: boolean;
  seal: boolean;
  legacyDates: LegacyDateRule;
};

function legacyDatesOf(value: string | undefined): LegacyDateRule {
  if (value === undefined) {
    return {};
  }
  const beforeSeq = /^[1-9][0-9]*$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(beforeSeq)) {
    throw new CopyError(`--legacy-dates-before-seq is not a positive whole number\n${USAGE}`);
  }
  return { beforeSeq };
}

function parsedArgs(argv: readonly string[]) {
  try {
    return parseArgs({
      args: [...argv],
      options: {
        apply: { type: 'boolean' },
        fence: { type: 'boolean' },
        'drain-outbox': { type: 'boolean' },
        retire: { type: 'boolean' },
        'seal-hash-epochs': { type: 'boolean' },
        'legacy-dates-before-seq': { type: 'string' },
      },
      strict: true,
    }).values;
  } catch {
    throw new CopyError(USAGE);
  }
}

export function parseFlags(argv: readonly string[]): Flags {
  const values = parsedArgs(argv);
  return {
    apply: values.apply === true,
    fence: values.fence === true,
    drain: values['drain-outbox'] === true,
    retire: values.retire === true,
    seal: values['seal-hash-epochs'] === true,
    legacyDates: legacyDatesOf(values['legacy-dates-before-seq']),
  };
}

export async function main(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  hooks: CopyHooks = {},
): Promise<number> {
  try {
    const { apply, fence, drain, retire, seal, legacyDates } = parseFlags(argv);
    if ([fence, drain, retire, seal].filter(Boolean).length > 1) {
      throw new CopyError(
        `--fence, --drain-outbox, --retire and --seal-hash-epochs are mutually exclusive\n${USAGE}`,
      );
    }
    const adminUrl = required(env, 'DATABASE_ADMIN_URL');
    const mode = apply ? 'applied' : 'dry run, nothing written';
    if (seal) {
      const report = await sealHashEpochs(
        { adminUrl, auditUrl: env['AUDIT_DATABASE_URL'], apply, legacyDates },
        hooks,
      );
      if (report) {
        say(
          report.applied
            ? `seal: hash version ${HASH_VERSION} from seq ${report.fromSeq} (${mode})`
            : `seal: hash version ${HASH_VERSION} would start at seq ${report.fromSeq}, ${report.legacy} (${mode})`,
        );
      }
      return 0;
    }
    const auditUrl = required(env, 'AUDIT_DATABASE_URL');
    if (drain) {
      const report = await drainOutboxToLegacy(
        { adminUrl, auditUrl, shipperUrl: env['AUDIT_SHIPPER_DATABASE_URL'], legacyDates },
        { apply },
        hooks,
      );
      say(`outbox rows queued: ${report.queued} (${mode})`);
      return 0;
    }
    const options = { adminUrl, auditUrl, apply, legacyDates };
    if (retire) {
      const retired = await retireLegacy(options, hooks);
      say(`retire: main audit_log rows ${apply ? 'retired' : 'to retire'}: ${retired} (${mode})`);
      return 0;
    }
    const report = fence ? await fenceChain(options, hooks) : await copyChain(options);
    say(
      `${fence ? 'fence: ' : ''}rows ${apply ? 'copied' : 'to copy'}: ${report.copied} (${mode})`,
    );
    return 0;
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : 'audit-copy failed'}\n`);
    return 1;
  }
}
