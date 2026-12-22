import { CHAIN_MOVED_TRIGGER } from '../../schema/index.js';
import { type CopyOptions, transfer, CHAIN_LOCK_SQL } from './copy-chain.js';
import type { CopyHooks, CopyReport } from './copy.types.js';
import { denyInsertSql } from './deny-insert-sql.js';
import { anchorAt, headOf, snapshot } from './head-of.js';
import { assertSplit, refuseRetired } from './legacy-state.js';
import { targetUrlOf } from './parse-flags.js';
import { verifyChainAt } from './verify-chain-at.js';
import { inLockedTransaction } from './in-locked-transaction.js';
import { withClients } from './with-clients.js';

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
    const anchor = anchorAt(await headOf(target));
    await verifyChainAt(targetUrl, undefined, 'target before lock', legacyDates);
    return inLockedTransaction(main, async () => {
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
      return { copied, applied: true };
    });
  });
}
