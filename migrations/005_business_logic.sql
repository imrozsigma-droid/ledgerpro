-- ═══ Business Logic Tables ═══

-- Double-Entry Ledger
-- Double-entry ledger
CREATE TABLE IF NOT EXISTS "ledger_entries" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "pair_id" UUID NOT NULL,
  -- BUG-18: this holds an account id. Every other account reference in the schema is a
  -- typed UUID; VARCHAR(100) here meant a ledger entry could point at an account that
  -- does not exist, and no join was type-safe.
  "account" UUID NOT NULL,
  "type" VARCHAR(10) NOT NULL CHECK (type IN ('debit', 'credit')),
  "amount_cents" BIGINT NOT NULL CHECK (amount_cents > 0),
  "reference_type" VARCHAR(50) NOT NULL,
  "reference_id" UUID,
  "description" TEXT DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- BUG-12: ledgerService filters on deleted_at IS NULL in three places (balance,
  -- entries, reverse). This table was the ONLY one generated without the column, so
  -- every ledger READ died with 'column deleted_at does not exist' — three endpoints
  -- 500ing while POST /ledger/entry worked, because it only inserts. Entries stay
  -- immutable by policy (corrections are reversals, never edits); the column exists so
  -- the shared soft-delete convention holds schema-wide.
  "deleted_at" TIMESTAMPTZ
);

-- Ledger entries are IMMUTABLE — no UPDATE or DELETE allowed
-- Corrections are made with reversal entries


ALTER TABLE "ledger_entries" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ledger_entries_tenant" ON "ledger_entries";
CREATE POLICY ledger_entries_tenant ON ledger_entries USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);


-- Approval Workflow
-- Approval workflow
CREATE TABLE IF NOT EXISTS "approvals" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "entity_type" VARCHAR(50) NOT NULL,
  "entity_id" UUID NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'pending_review'
    CHECK (status IN ('pending_review', 'approved', 'rejected')),
  "requested_by" UUID NOT NULL,
  "reviewed_by" UUID,
  "note" TEXT DEFAULT '',
  "review_comment" TEXT DEFAULT '',
  "reviewed_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "deleted_at" TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_approvals_entity ON "approvals" (tenant_id, entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_approvals_pending ON "approvals" (tenant_id, status) WHERE status = 'pending_review';

ALTER TABLE "approvals" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "approvals_tenant" ON "approvals";
CREATE POLICY approvals_tenant ON approvals USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);


-- Sequential Reference Generator
-- Reference counter for sequential IDs
CREATE TABLE IF NOT EXISTS "reference_counters" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "prefix" VARCHAR(10) NOT NULL,
  "last_value" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uidx_ref_counter ON "reference_counters" (tenant_id, prefix);
ALTER TABLE reference_counters ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "reference_counters_tenant" ON "reference_counters";
CREATE POLICY reference_counters_tenant ON reference_counters USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);


-- Multi-Currency / FX
-- Global ISO-4217 reference data (facts, not tenant data — no tenant_id/RLS).
-- Read-only by design: no write endpoint exists; exponent drives all rounding.
CREATE TABLE IF NOT EXISTS currencies (
  code     TEXT PRIMARY KEY CHECK (code ~ '^[A-Z]{3}$'),
  name     TEXT NOT NULL,
  exponent SMALLINT NOT NULL DEFAULT 2 CHECK (exponent BETWEEN 0 AND 4),
  active   BOOLEAN NOT NULL DEFAULT TRUE
);

INSERT INTO currencies (code, name, exponent) VALUES
  ('USD', 'US Dollar', 2), ('EUR', 'Euro', 2), ('GBP', 'Pound Sterling', 2),
  ('INR', 'Indian Rupee', 2), ('JPY', 'Japanese Yen', 0), ('CNY', 'Yuan Renminbi', 2),
  ('AUD', 'Australian Dollar', 2), ('CAD', 'Canadian Dollar', 2), ('CHF', 'Swiss Franc', 2),
  ('SGD', 'Singapore Dollar', 2), ('HKD', 'Hong Kong Dollar', 2), ('AED', 'UAE Dirham', 2),
  ('SAR', 'Saudi Riyal', 2), ('NZD', 'New Zealand Dollar', 2), ('ZAR', 'South African Rand', 2),
  ('KWD', 'Kuwaiti Dinar', 3), ('BHD', 'Bahraini Dinar', 3), ('OMR', 'Omani Rial', 3)
ON CONFLICT (code) DO NOTHING;

-- Append-only: rates are inserted, never updated — history IS the audit trail.
CREATE TABLE IF NOT EXISTS exchange_rates (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      UUID NOT NULL,
  base_currency  TEXT NOT NULL REFERENCES currencies(code),
  quote_currency TEXT NOT NULL REFERENCES currencies(code),
  rate           NUMERIC(24,12) NOT NULL CHECK (rate > 0),
  source         TEXT NOT NULL DEFAULT 'manual',
  effective_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by     UUID,
  created_at     TIMESTAMPTZ DEFAULT NOW(),
  CHECK (base_currency <> quote_currency)
);

CREATE INDEX IF NOT EXISTS idx_fx_rates_lookup ON exchange_rates (tenant_id, base_currency, quote_currency, effective_at DESC);

ALTER TABLE exchange_rates ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS exchange_rates_tenant ON exchange_rates;
DROP POLICY IF EXISTS "exchange_rates_tenant" ON "exchange_rates";
CREATE POLICY exchange_rates_tenant ON exchange_rates
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS fx_conversions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL,
  rate_id       UUID REFERENCES exchange_rates(id),
  from_currency TEXT NOT NULL REFERENCES currencies(code),
  to_currency   TEXT NOT NULL REFERENCES currencies(code),
  amount_in     NUMERIC(28,10) NOT NULL CHECK (amount_in > 0),
  amount_out    NUMERIC(38,10) NOT NULL CHECK (amount_out >= 0),
  rate_used     NUMERIC(24,12) NOT NULL CHECK (rate_used > 0),
  inverted      BOOLEAN NOT NULL DEFAULT FALSE,
  reference     TEXT,
  created_by    UUID,
  created_at    TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fx_conversions_tenant ON fx_conversions (tenant_id, created_at DESC);

ALTER TABLE fx_conversions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS fx_conversions_tenant ON fx_conversions;
DROP POLICY IF EXISTS "fx_conversions_tenant" ON "fx_conversions";
CREATE POLICY fx_conversions_tenant ON fx_conversions
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

