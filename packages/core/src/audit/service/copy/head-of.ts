import { Client } from 'pg';
import type { Head } from './copy.types.js';
import { say } from './say.js';

export async function headOf(db: Client): Promise<Head | undefined> {
  const { rows } = await db.query<Head>(
    'SELECT seq::text AS seq, hash FROM audit_log ORDER BY audit_log.seq DESC LIMIT 1',
  );
  return rows[0];
}

export async function snapshot(label: string, db: Client): Promise<void> {
  const head = await headOf(db);
  const { rows } = await db.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM audit_log',
  );
  say(`${label}: rows=${rows[0]?.count} head=${head ? `${head.seq}:${head.hash}` : 'none'}`);
}

export async function holdsHead(db: Client, head: Head): Promise<boolean> {
  const { rows } = await db.query<{ hash: string }>('SELECT hash FROM audit_log WHERE seq = $1', [
    head.seq,
  ]);
  return rows[0]?.hash === head.hash;
}
