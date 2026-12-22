export const denyInsertSql = (trigger: string, message: string) => [
  `CREATE OR REPLACE FUNCTION ${trigger}_deny() RETURNS trigger
     LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
     BEGIN
       RAISE EXCEPTION '${message}: % is not permitted here', TG_OP;
     END;
     $$`,
  `CREATE OR REPLACE TRIGGER ${trigger}
     BEFORE INSERT ON audit_log
     FOR EACH STATEMENT EXECUTE FUNCTION ${trigger}_deny()`,
  `ALTER TABLE audit_log ENABLE ALWAYS TRIGGER ${trigger}`,
];
