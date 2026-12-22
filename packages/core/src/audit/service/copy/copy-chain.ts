import { Client } from 'pg';
import type { LegacyDateRule } from '../chain/hash-version-at.js';
import type { AuditChainAnchor } from '../chain/verify-audit-chain.js';
import { CopyError } from './copy.errors.js';
import type { Head, CopyReport } from './copy.types.js';
import { epochGap, epochText } from './epochs-of.js';
import { headOf, snapshot } from './head-of.js';
import { refuseRetired } from './legacy-state.js';
import { targetUrlOf } from './parse-flags.js';
import { verifyChainAt } from './verify-chain-at.js';
import { LOCK_TIMEOUT, withClients } from './with-clients.js';

export const BATCH_SIZE = 1000;

export const CHAIN_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtext('audit_log'))`;

const COLUMNS_SQL = `SELECT a.attname || ' ' || format_type(a.atttypid, a.atttypmod) AS col
  FROM pg_attribute a
 WHERE a.attrelid = to_regclass('public.audit_log') AND a.attnum > 0 AND NOT a.attisdropped
 ORDER BY a.attnum`;

export const digestSql = (rows: string) =>
  `SELECT max(seq)::text AS last, count(*)::text AS count,
          md5(coalesce(string_agg(t::text, E'\\n' ORDER BY t.seq), '')) AS digest
     FROM (${rows}) t`;

export const INSERT_EPOCH_SQL = 'INSERT INTO audit_hash_epoch (version, from_seq) VALUES ($1, $2)';

export type CopyOptions = {
  adminUrl: string;
  auditUrl: string;
  apply: boolean;
  legacyDates: LegacyDateRule;
};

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

export async function assertSameShape(source: Client, target: Client): Promise<void> {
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

export async function transfer(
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

export async function copyChain({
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
