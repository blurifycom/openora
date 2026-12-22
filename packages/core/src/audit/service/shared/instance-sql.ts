export const INSTANCE_SQL = `SELECT current_database() || ':' || d.oid::text || '@'
          || extract(epoch FROM pg_postmaster_start_time())::text AS instance
     FROM pg_database d WHERE d.datname = current_database()`;
