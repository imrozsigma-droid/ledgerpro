/**
 * 📒 Double-Entry Ledger Service
 * Every money movement creates two entries: one debit, one credit.
 * Entries are immutable — corrections are made with reversal entries.
 * All amounts in smallest currency unit (integer) — never floats.
 */
import { pool } from '../db/pg.js';

/**
 * Create a ledger entry (always creates debit + credit pair)
 * @param {string} tenantId
 * @param {string} debitAccount — account being debited
 * @param {string} creditAccount — account being credited
 * @param {number} amountCents — amount in smallest currency unit
 * @param {string} referenceType — 'payment', 'refund', 'settlement', 'fee'
 * @param {string} referenceId — ID of the source transaction
 * @param {string} description — human-readable description
 */
export async function createLedgerEntry(tenantId, debitAccount, creditAccount, amountCents, referenceType, referenceId, description = '') {
  // amount_cents is BIGINT, and node-postgres marshals BIGINT as a STRING to avoid
  // silent precision loss past 2^53. So a value read back out of the ledger arrives as
  // "500", and Number.isInteger("500") is false — which made reverseLedgerEntry, the
  // documented correction path for immutable entries, throw 400 on every call. Coerce
  // once here and validate the coerced value, so both a JS number and a pg BIGINT
  // string are accepted while a genuinely non-numeric or fractional amount still fails.
  const _amt = typeof amountCents === 'number' ? amountCents : Number(amountCents);
  if (!Number.isInteger(_amt) || _amt <= 0) {
    throw Object.assign(new Error('Amount must be a positive integer in smallest currency unit'), { status: 400 });
  }
  amountCents = _amt;
  if (debitAccount === creditAccount) {
    throw Object.assign(new Error('Debit and credit accounts cannot be the same'), { status: 400 });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Generate a pair ID to link the two entries
    const { rows: [{ id: pairId }] } = await client.query(
      "SELECT gen_random_uuid() as id"
    );

    // Debit entry
    await client.query(
      `INSERT INTO ledger_entries (tenant_id, pair_id, account, type, amount_cents, reference_type, reference_id, description, created_at)
       VALUES ($1, $2, $3, 'debit', $4, $5, $6, $7, NOW())`,
      [tenantId, pairId, debitAccount, amountCents, referenceType, referenceId, description]
    );

    // Credit entry
    await client.query(
      `INSERT INTO ledger_entries (tenant_id, pair_id, account, type, amount_cents, reference_type, reference_id, description, created_at)
       VALUES ($1, $2, $3, 'credit', $4, $5, $6, $7, NOW())`,
      [tenantId, pairId, creditAccount, amountCents, referenceType, referenceId, description]
    );

    await client.query('COMMIT');
    return { pair_id: pairId, debit: debitAccount, credit: creditAccount, amount_cents: amountCents };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Reverse a ledger entry — creates opposite entries with same pair reference
 */
export async function reverseLedgerEntry(tenantId, originalPairId, reason = 'reversal') {
  const { rows: originals } = await pool.query(
    `SELECT account, type, amount_cents, reference_type, reference_id
     FROM ledger_entries WHERE tenant_id = $1 AND deleted_at IS NULL AND pair_id = $2`,
    [tenantId, originalPairId]
  );

  if (originals.length !== 2) throw Object.assign(new Error('Original entry pair not found'), { status: 404 });

  const debitEntry = originals.find(e => e.type === 'debit');
  const creditEntry = originals.find(e => e.type === 'credit');

  // Reverse: swap debit and credit
  return createLedgerEntry(
    tenantId,
    creditEntry.account,
    debitEntry.account,
    debitEntry.amount_cents,
    'reversal',
    originalPairId,
    reason
  );
}

/**
 * Get account balance from ledger
 */
export async function getAccountBalance(tenantId, account) {
  const { rows } = await pool.query(
    `SELECT
       COALESCE(SUM(CASE WHEN type = 'credit' THEN amount_cents ELSE 0 END), 0) as total_credits,
       COALESCE(SUM(CASE WHEN type = 'debit' THEN amount_cents ELSE 0 END), 0) as total_debits,
       COALESCE(SUM(CASE WHEN type = 'credit' THEN amount_cents ELSE -amount_cents END), 0) as balance_cents
     FROM ledger_entries
     WHERE tenant_id = $1 AND deleted_at IS NULL AND account = $2`,
    [tenantId, account]
  );
  return rows[0];
}

/**
 * Get ledger entries for an account with pagination
 */
export async function getAccountLedger(tenantId, account, limit = 50, offset = 0) {
  const { rows } = await pool.query(
    `SELECT id, pair_id, type, amount_cents, reference_type, reference_id, description, created_at
     FROM ledger_entries
     WHERE tenant_id = $1 AND deleted_at IS NULL AND account = $2
     ORDER BY created_at DESC
     LIMIT $3 OFFSET $4`,
    [tenantId, account, limit, offset]
  );
  return rows;
}
