DO $$
DECLARE
  dependent_tables regclass[];
  dependent_columns name[];
  i integer;
BEGIN
  SELECT array_agg(a.attrelid::regclass ORDER BY a.attrelid, a.attnum), array_agg(a.attname ORDER BY a.attrelid, a.attnum)
  INTO dependent_tables, dependent_columns
  FROM pg_attribute a
  JOIN pg_class c ON c.oid = a.attrelid
  WHERE a.atttypid = 'public.wallet_transaction_type'::regtype
    AND a.attnum > 0
    AND NOT a.attisdropped
    AND a.attinhcount = 0
    AND c.relkind IN ('r', 'p');
  FOR i IN 1 .. coalesce(array_length(dependent_tables, 1), 0) LOOP
    EXECUTE format('ALTER TABLE %s ALTER COLUMN %I SET DATA TYPE text', dependent_tables[i], dependent_columns[i]);
  END LOOP;
  DROP TYPE "public"."wallet_transaction_type";
  CREATE TYPE "public"."wallet_transaction_type" AS ENUM('deposit', 'withdrawal', 'bet', 'win', 'loss', 'bonus', 'gift', 'rain', 'manual_credit', 'manual_debit', 'swap_out', 'swap_in', 'bet_reversal', 'cashback', 'win_reversal', 'donation', 'referral_reward');
  FOR i IN 1 .. coalesce(array_length(dependent_tables, 1), 0) LOOP
    EXECUTE format('ALTER TABLE %s ALTER COLUMN %I SET DATA TYPE "public"."wallet_transaction_type" USING %I::"public"."wallet_transaction_type"', dependent_tables[i], dependent_columns[i], dependent_columns[i]);
  END LOOP;
END $$;
