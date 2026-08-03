/**
 * 📊 Sheets append wiring (auto-generated, declaration-driven).
 *
 * Spec chose: ### sheets → append_row → "append every posted transaction to the organization's Google Sheet ledger"
 * Binding: transaction.posted → sheets.service.appendRow('transactions')
 *
 * Boot-safe: unconfigured SHEETS_* env or a missing/failed service logs and skips —
 * a spreadsheet hiccup can never fail or slow the API request that triggered it.
 */
import { subscribe } from './dispatcher.js';

const BINDINGS = [
  {
    "entity": "transaction",
    "event": "posted",
    "sheetName": "transactions",
    "columns": [
      "id",
      "description",
      "reference",
      "debit_account_id",
      "credit_account_id",
      "amount",
      "currency",
      "transaction_date",
      "account_id",
      "type",
      "metadata"
    ]
  }
];

// Sheets cells hold scalars — a Date or a JSON column would otherwise land as
// [object Object] and silently corrupt the ledger row.
function _cell(val) {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) return val.toISOString();
  return typeof val === 'object' ? JSON.stringify(val) : val;
}

async function appendRecordRow(b, record, tenantId) {
  if (!process.env.SHEETS_SPREADSHEET_ID || !process.env.SHEETS_CLIENT_EMAIL || !process.env.SHEETS_PRIVATE_KEY) {
    console.warn('[sheets] ' + b.entity + '.' + b.event + ' skipped — SHEETS_* not configured');
    return;
  }
  if (!record || !record.id) {
    console.warn('[sheets] ' + b.entity + '.' + b.event + ' skipped — event carried no record');
    return;
  }
  const values = [tenantId ?? ''].concat(b.columns.map((c) => _cell(record[c])));
  try {
    const svc = await import('../services/sheets.service.js');
    if (typeof svc.appendRow !== 'function') { console.warn('[sheets] appendRow not exported — skipped'); return; }
    await svc.appendRow(b.sheetName, values);
  } catch (err) {
    console.warn('[sheets] appendRow for ' + b.entity + ' ' + record.id + ' failed: ' + (err && err.message));
  }
}

export function registerSheetsSubscribers() {
  for (const b of BINDINGS) {
    subscribe(b.entity + '.' + b.event, async (payload) => {
      try {
        const record = payload && payload.data ? (payload.data[b.entity] || payload.data.record || payload.data) : {};
        await appendRecordRow(b, record, payload && payload.tenantId);
      } catch (err) {
        console.warn('[sheets] ' + b.entity + '.' + b.event + ' handler error: ' + (err && err.message));
      }
    });
    console.log('   📊 sheets: appendRow <- ' + b.entity + '.' + b.event);
  }
}
