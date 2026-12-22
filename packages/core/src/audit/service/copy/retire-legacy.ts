import { foldAsync, walkPages } from '@openora/core/server';
import { Client } from 'pg';
import { AUDIT_MIGRATIONS_TABLE } from '../../migrate.js';
import { CHAIN_MOVED_TRIGGER } from '../../schema/index.js';
import { AUDIT_MIGRATION_LOCK } from '../shared/audit-migration-lock.js';
import {
  assertSameShape,
  digestSql,
  COPY_BATCH_SIZE,
  type CopyOptions,
  CHAIN_LOCK_SQL,
} from './copy-chain.js';
import { CopyError } from './copy.errors.js';
import type { Digest, CopyHooks } from './copy.types.js';
import { epochGap } from './epochs-of.js';
import { snapshot } from './head-of.js';
import { assertSplit, legacyState } from './legacy-state.js';
import { targetUrlOf } from './parse-flags.js';
import { say } from './say.js';
import { verifyChainAt } from './verify-chain-at.js';
import { inLockedTransaction } from './in-locked-transaction.js';
import { withClients } from './with-clients.js';

const RETIRE_SQL = [
  'DROP TABLE audit_log',
  'DROP TABLE IF EXISTS audit_hash_epoch',
  'DROP FUNCTION IF EXISTS audit_hash_epoch_in_order()',
  'DROP FUNCTION IF EXISTS audit_outbox_entry_chained(uuid, jsonb)',
  `DROP FUNCTION IF EXISTS ${CHAIN_MOVED_TRIGGER}_deny()`,
  'DROP TYPE IF EXISTS audit_actor_type',
  `DROP TABLE IF EXISTS ${AUDIT_MIGRATIONS_TABLE}`,
];

async function assertLegacyCopied(main: Client, target: Client): Promise<number> {
  await assertSameShape(main, target);
  if ((await epochGap(main, target)).missing.length > 0) {
    throw new CopyError(
      'the audit database lacks hash epochs of the main audit_log: run openora-audit-copy --apply first',
    );
  }
  const compared = walkPages({
    read: async (after: string | null) => {
      const cursor = after ?? '0';
      const { rows: source } = await main.query<Digest>(
        digestSql(`SELECT * FROM audit_log WHERE seq > $1 ORDER BY seq LIMIT ${COPY_BATCH_SIZE}`),
        [cursor],
      );
      const last = source[0]?.last;
      if (!last) {
        return null;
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
      return { last, count: Number(source[0]?.count) };
    },
    next: (batch) => batch?.last,
  });
  return foldAsync(compared, { seed: 0, step: (rows, batch) => rows + (batch?.count ?? 0) });
}

export async function retireLegacy(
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
    return inLockedTransaction(main, async () => {
      await hooks.beforeRetireLock?.();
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
      return retired;
    });
  });
}
