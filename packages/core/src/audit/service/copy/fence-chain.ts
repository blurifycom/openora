import { CHAIN_MOVED_TRIGGER } from '../../schema/index.js';
import { type CopyOptions, transfer, CHAIN_LOCK_SQL } from './copy-chain.js';
import type { CopyHooks, CopyReport } from './copy.types.js';
import { denyInsertSql } from './deny-insert-sql.js';
import { headOf, snapshot } from './head-of.js';
import { assertSplit, refuseRetired } from './legacy-state.js';
import { targetUrlOf } from './parse-flags.js';
import { verifyChainAt } from './verify-chain-at.js';
import { withClients, LOCK_TIMEOUT } from './with-clients.js';

const DENY_MOVED_SQL = denyInsertSql(CHAIN_MOVED_TRIGGER, 'audit_log moved to its own database');

export async function fenceChain(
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
