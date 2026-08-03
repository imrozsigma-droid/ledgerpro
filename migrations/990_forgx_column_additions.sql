-- ═══════════════════════════════════════════════════
-- 🧬 FORGX SCHEMA EVOLUTION — additive column changes
-- Columns added to existing tables since the initial generation.
-- Every statement is idempotent (IF NOT EXISTS) and NON-destructive:
-- safe to run on a live database, and safe to re-run.
-- Generated: 2026-07-31
-- ═══════════════════════════════════════════════════

-- ─── TYPE RECONCILIATION ───────────────────────────
-- Asks the database what each column IS and widens only the ones that differ from
-- what this generation intends. A no-op on a database already in the right shape,
-- so it is safe to re-run. CREATE TABLE IF NOT EXISTS cannot do this: it skips the
-- table entirely once it exists, which is why a corrected type never landed.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('accounts', 'status', 'text', 'TEXT'),
    ('accounts', 'account_type', 'text', 'TEXT'),
    ('customers', 'tax_id', 'text', 'TEXT'),
    ('customers', 'phone', 'text', 'TEXT'),
    ('customers', 'company', 'text', 'TEXT'),
    ('customers', 'avatar_url', 'text', 'TEXT'),
    ('customers', 'lifetime_value', 'text', 'TEXT'),
    ('customers', 'notes', 'text', 'TEXT'),
    ('expenses', 'status', 'text', 'TEXT'),
    ('expenses', 'description', 'text', 'TEXT'),
    ('expenses', 'category', 'text', 'TEXT'),
    ('expenses', 'receipt_key', 'text', 'TEXT'),
    ('expenses', 'title', 'text', 'TEXT'),
    ('expenses', 'receipt_url', 'text', 'TEXT'),
    ('expenses', 'rejected_reason', 'text', 'TEXT'),
    ('invoices', 'invoice_number', 'text', 'TEXT'),
    ('invoices', 'notes', 'text', 'TEXT'),
    ('invoices', 'status', 'text', 'TEXT'),
    ('payments', 'method', 'text', 'TEXT'),
    ('payments', 'reference', 'text', 'TEXT'),
    ('payments', 'description', 'text', 'TEXT'),
    ('payments', 'refund_reason', 'text', 'TEXT'),
    ('transactions', 'status', 'text', 'TEXT'),
    ('transactions', 'description', 'text', 'TEXT'),
    ('transactions', 'reference', 'text', 'TEXT'),
    ('transactions', 'type', 'text', 'TEXT')
  ) AS t(tbl, col, want_live, want_ddl) LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns c
       WHERE c.table_schema = 'public' AND c.table_name = r.tbl
         AND c.column_name = r.col AND c.data_type <> r.want_live
    ) THEN
      BEGIN
        RAISE NOTICE 'forgx: widening %.% to %', r.tbl, r.col, r.want_ddl;
        EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE %s USING %I::%s',
                       r.tbl, r.col, r.want_ddl, r.col, r.want_ddl);
      EXCEPTION WHEN others THEN
        RAISE WARNING 'forgx: could not widen %.% to % — %. Left as-is; reconcile by hand.',
                      r.tbl, r.col, r.want_ddl, SQLERRM;
      END;
    END IF;
  END LOOP;
END $$;


SELECT 1;
