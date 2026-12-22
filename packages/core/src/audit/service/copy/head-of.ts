import { Client } from 'pg';
import type { AuditChainAnchor } from '../chain/verify-audit-chain.js';
import type { Head } from './copy.types.js';
import { say } from './say.js';

export async function headOf(db: Client): Promise<Head | undefined> {
  const { rows } = await db.query<Head>(
    'SELECT seq::text AS seq, hash FROM audit_log ORDER BY audit_log.seq DESC LIMIT 1',
  );
  return rows[0];
}

export const anchorAt = (head: Head | undefined): AuditChainAnchor | undefined =>
  head && { fromSeq: Number(head.seq), fromHash: head.hash };

export async function rowCount(
  db: Client,
  table: 'audit_log' | 'audit_outbox' | 'audit_outbox_rejected',
): Promise<number> {
  const { rows } = await db.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM ${table}`,
  );
  return Number(rows[0]?.count);
}

export async function snapshot(label: string, db: Client): Promise<void> {
  const head = await headOf(db);
  const rows = await rowCount(db, 'audit_log');
  say(`${label}: rows=${rows} head=${head ? `${head.seq}:${head.hash}` : 'none'}`);
}

export async function holdsHead(db: Client, head: Head): Promise<boolean> {
  const { rows } = await db.query<{ hash: string }>('SELECT hash FROM audit_log WHERE seq = $1', [
    head.seq,
  ]);
  return rows[0]?.hash === head.hash;
}
