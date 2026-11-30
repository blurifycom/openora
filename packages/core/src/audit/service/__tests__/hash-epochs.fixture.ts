export const UNSEAL_HASH_EPOCHS_SQL = `ALTER TABLE audit_hash_epoch DISABLE TRIGGER USER;
  DELETE FROM audit_hash_epoch;
  DO $$
  DECLARE
    trigger_name name;
  BEGIN
    FOR trigger_name IN
      SELECT tgname FROM pg_trigger WHERE tgrelid = 'audit_hash_epoch'::regclass AND NOT tgisinternal
    LOOP
      EXECUTE format('ALTER TABLE audit_hash_epoch ENABLE ALWAYS TRIGGER %I', trigger_name);
    END LOOP;
  END;
  $$`;
