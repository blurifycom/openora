import { sql, asc } from 'drizzle-orm';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import {
  type AuditHashEpoch,
  type AuditLog,
  HASH_VERSION,
  HASH_EPOCH_PRESENT_SQL,
  auditHashEpoch,
} from '../../schema/index.js';
import { HashVersionError } from './chain.errors.js';

export const LEGACY_DATE_VERSION = 1;

export type HashEpoch = Pick<AuditHashEpoch, 'version' | 'fromSeq'>;

export type LegacyDateRule = { beforeSeq?: number };

export function hashVersionAt(
  seq: AuditLog['seq'],
  epochs: readonly HashEpoch[],
  legacyDates: LegacyDateRule = {},
): number {
  if (epochs.length === 0) {
    return legacyDates.beforeSeq !== undefined && seq < legacyDates.beforeSeq
      ? LEGACY_DATE_VERSION
      : HASH_VERSION;
  }
  let version = LEGACY_DATE_VERSION;
  for (const epoch of epochs) {
    if (epoch.fromSeq <= seq) {
      version = epoch.version;
    }
  }
  return version;
}

export async function hashEpochsOf(db: DrizzleDb | DrizzleTx): Promise<HashEpoch[]> {
  const { rows } = await db.execute<{ present: boolean }>(sql.raw(HASH_EPOCH_PRESENT_SQL));
  if (!rows[0]?.present) {
    return [];
  }
  const epochs = await db
    .select({ version: auditHashEpoch.version, fromSeq: auditHashEpoch.fromSeq })
    .from(auditHashEpoch)
    .orderBy(asc(auditHashEpoch.fromSeq));
  const unknown = epochs.find(({ version }) => version > HASH_VERSION);
  if (unknown) {
    throw new HashVersionError(unknown.version);
  }
  return epochs;
}
