import type { AuditLog } from '../../schema/index.js';
import {
  type CanonicalHashInput,
  computeHash,
  isoTimestampCount,
  legacyDateSelections,
  computeLegacyDateHash,
} from './compute-hash.js';
import { LEGACY_DATE_VERSION } from './hash-version-at.js';

const hashFieldsOf = (row: AuditLog): CanonicalHashInput => ({
  id: row.id,
  actorId: row.actorId ?? null,
  actorType: row.actorType,
  action: row.action,
  resourceType: row.resourceType,
  resourceId: row.resourceId ?? null,
  before: row.before ?? null,
  after: row.after ?? null,
  result: row.result ?? null,
  seq: row.seq,
  createdAt: row.createdAt.toISOString(),
  prevHash: row.prevHash ?? null,
});

export type RowHashMatch = 'current' | 'legacyDate' | 'mismatch';

export function rowHashMatch(row: AuditLog, version: number): RowHashMatch {
  const fields = hashFieldsOf(row);
  if (row.hash === computeHash(fields)) {
    return 'current';
  }
  if (version !== LEGACY_DATE_VERSION) {
    return 'mismatch';
  }
  const positions = isoTimestampCount(fields);
  if (positions === 0) {
    return 'mismatch';
  }
  for (const replace of legacyDateSelections(positions)) {
    if (row.hash === computeLegacyDateHash(fields, replace)) {
      return 'legacyDate';
    }
  }
  return 'mismatch';
}
