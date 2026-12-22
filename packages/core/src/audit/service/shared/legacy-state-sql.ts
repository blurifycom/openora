import { CHAIN_MOVED_TRIGGER } from '../../schema/index.js';

export type LegacyState = { present: boolean; fenced: boolean };

export const LEGACY_STATE_SQL = `SELECT to_regclass('public.audit_log') IS NOT NULL AS present,
       EXISTS (SELECT 1 FROM pg_trigger
                WHERE tgrelid = to_regclass('public.audit_log')
                  AND tgname = '${CHAIN_MOVED_TRIGGER}' AND tgenabled = 'A') AS fenced`;
