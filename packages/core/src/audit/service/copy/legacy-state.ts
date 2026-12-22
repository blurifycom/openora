import { Client } from 'pg';
import { CHAIN_MOVED_TRIGGER, CHAIN_SPLIT_SQL } from '../../schema/index.js';
import { CopyError } from './copy.errors.js';
import type { LegacyState } from './copy.types.js';

const LEGACY_STATE_SQL = `SELECT to_regclass('public.audit_log') IS NOT NULL AS present,
       EXISTS (SELECT 1 FROM pg_trigger
                WHERE tgrelid = to_regclass('public.audit_log')
                  AND tgname = '${CHAIN_MOVED_TRIGGER}' AND tgenabled = 'A') AS fenced`;

const RETIRED =
  'the main audit_log was retired: the audit database holds the only copy of the chain';

export async function isSplit(main: Client): Promise<boolean> {
  const { rows } = await main.query<{ split: boolean }>(CHAIN_SPLIT_SQL);
  return rows[0]?.split ?? false;
}

export async function assertSplit(main: Client): Promise<void> {
  if (!(await isSplit(main))) {
    throw new CopyError(
      'the main database is not split: run migrate with AUDIT_DATABASE_URL and AUDIT_SHIPPER_DATABASE_URL first',
    );
  }
}

export async function legacyState(main: Client): Promise<LegacyState> {
  const { rows } = await main.query<LegacyState>(LEGACY_STATE_SQL);
  return rows[0] ?? { present: false, fenced: false };
}

export async function refuseRetired(main: Client): Promise<void> {
  if (!(await legacyState(main)).present) {
    throw new CopyError(`${RETIRED}: nothing to copy, fence or drain`);
  }
}
