import { fileURLToPath } from 'node:url';
import { runMigrations } from '@openora/core/server/migrate';

const DEDUPE_ACTIVE_RG_FLAGS_SQL = `
DO $$
BEGIN
  IF to_regclass('rg_flag') IS NULL
    OR to_regclass('rg_flag_active_user_id_flag_type_limit_type_key') IS NOT NULL THEN
    RETURN;
  END IF;
  UPDATE rg_flag AS f
  SET status = 'cleared', cleared_at = now()
  FROM (
    SELECT id, row_number() OVER (
      PARTITION BY user_id, flag_type, coalesce(limit_type, '')
      ORDER BY flagged_at ASC, id ASC
    ) AS age_rank
    FROM rg_flag
    WHERE status = 'active'
  ) AS ranked
  WHERE f.id = ranked.id AND ranked.age_rank > 1;
END $$;
`;

export function migrate(databaseUrl?: string) {
  return runMigrations({
    migrationsFolder: fileURLToPath(new URL('./drizzle/migrations', import.meta.url)),
    migrationsTable: '__drizzle_migrations_compliance',
    migrationsSchema: 'drizzle',
    lockedPreSql: [DEDUPE_ACTIVE_RG_FLAGS_SQL],
    ...(databaseUrl ? { databaseUrl } : {}),
  });
}
