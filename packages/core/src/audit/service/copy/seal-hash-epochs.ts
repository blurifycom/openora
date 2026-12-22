import { HASH_VERSION } from '../../schema/index.js';
import type { LegacyDateRule } from '../chain/hash-version-at.js';
import {
  type AuditChainAnchor,
  type AuditChainVerdict,
  verifyAuditChain,
} from '../chain/verify-audit-chain.js';
import { CHAIN_LOCK_SQL, INSERT_EPOCH_SQL } from './copy-chain.js';
import { CopyError } from './copy.errors.js';
import type { CopyHooks } from './copy.types.js';
import { epochsOf, epochText } from './epochs-of.js';
import { headOf, holdsHead } from './head-of.js';
import { isSplit, legacyState } from './legacy-state.js';
import { targetUrlOf } from './parse-flags.js';
import { say } from './say.js';
import { legacyRuleText } from './verify-chain-at.js';
import { withDb, withClient, LOCK_TIMEOUT } from './with-clients.js';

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

export async function sealHashEpochs(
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
