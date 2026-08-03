/**
 * 🔢 Sequential Reference Generator
 * Generates human-readable sequential references like INV-00001, ORD-00042.
 * Uses database sequence for atomicity.
 */
import { pool } from '../db/pg.js';

/**
 * Generate next reference for a given prefix
 * @param {string} tenantId
 * @param {string} prefix — e.g. 'INV', 'ORD', 'TXN' (callers pass the spec's own prefix)
 * @param {number} padLength — zero-pad length (default 5)
 * @returns {string} e.g. 'INV-00001'
 */
export async function generateReference(tenantId, prefix = 'REF', padLength = 5) {
  const { rows } = await pool.query(
    `INSERT INTO reference_counters (tenant_id, prefix, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (tenant_id, prefix)
     DO UPDATE SET last_value = reference_counters.last_value + 1
     RETURNING last_value`,
    [tenantId, prefix]
  );

  // M2: the counter's own value IS the sequence. A previous +20000 vanity offset made
  // the first record look like the twenty-thousandth — harmless for a booking code, wrong
  // for a spec that says "invoice numbers are sequential per organization", where the
  // first invoice of an organization must be number one.
  return prefix + '-' + String(rows[0].last_value).padStart(padLength, '0');
}
