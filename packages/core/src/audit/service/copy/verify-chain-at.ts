import type { LegacyDateRule } from '../chain/hash-version-at.js';
import {
  type AuditChainAnchor,
  verifyAuditChain,
  type AuditChainVerdict,
} from '../chain/verify-audit-chain.js';
import { CopyError } from './copy.errors.js';
import { epochText } from './epochs-of.js';
import { say } from './say.js';
import { withDb } from './with-clients.js';

export async function verifyChainAt(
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

export function legacyRuleText(verdict: AuditChainVerdict, legacyDates: LegacyDateRule): string {
  if (verdict.hashEpochs.length > 0) {
    return `hash epochs ${epochText(verdict.hashEpochs)}, ${verdict.legacyDateRows} rows by the legacy date rule`;
  }
  return legacyDates.beforeSeq === undefined
    ? 'legacy date rule off'
    : `${verdict.legacyDateRows} rows before seq ${legacyDates.beforeSeq} by the legacy date rule`;
}
