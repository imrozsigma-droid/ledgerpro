import 'dotenv/config';
import pg from 'pg';
import { trackCoverage, note } from './harness.mjs';
trackCoverage('tier2');
import { hashPassword } from '../src/services/authService.js';

const BASE = 'http://localhost:3000';
const PW = 'TestPass1!';
const stamp = Date.now();

const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

const R = [];
function rec(name, expected, actual, note = '') {
  const pass = expected === actual;
  R.push({ name, expected, actual, pass, note });
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${expected}|${actual}]  ${name}${note ? '  — ' + note : ''}`);
  return pass;
}
function recReject(name, status, note='') { const ok=(status===400||status===422); R.push({name,expected:'4xx',actual:status,pass:ok,note}); console.log(`${ok?'PASS':'FAIL'}  [4xx|${status}]  ${name}${note?'  — '+note:''}`); return ok; }
function recTrue(name, cond, note = '') { return rec(name, true, !!cond, note); }

const jar = (r) => (r.headers.getSetCookie ? r.headers.getSetCookie() : []).map((c) => c.split(';')[0]).join('; ');
async function call(m, p, o = {}) {
  note(m, p);
  const r = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json', ...(o.cookie ? { cookie: o.cookie } : {}) }, body: o.body ? JSON.stringify(o.body) : undefined });
  let j = null; try { j = await r.json(); } catch (_) {}
  return { status: r.status, json: j, cookie: jar(r) };
}

// ── auth ──────────────────────────────────────────────────────────────────
const su = await call('POST', '/auth/signup', { body: { email: `o${stamp}@t.io`, password: PW } });
if (su.status !== 201) { console.error('signup failed', su.json); process.exit(1); }
const tenant = su.json.user.tenant_id;
const hash = await hashPassword(PW);
const C = { owner2: su.cookie };
for (const role of ['admin', 'accountant', 'viewer']) {
  const email = `${role}${stamp}@t.io`;
  await db.query('INSERT INTO users (email,password_hash,tenant_id,role) VALUES ($1,$2,$3,$4)', [email, hash, tenant, role]);
  const li = await call('POST', '/auth/login', { body: { email, password: PW } });
  if (li.status !== 200) { console.error('login failed', role, li.status, li.json); process.exit(1); }
  C[role] = li.cookie;
}
console.log(`\ntenant=${tenant}  roles ready\n`);

// ── fixtures: accounts (BUG-4 workaround: account_type must be an integer) ──
async function mkAccount(name, currency) {
  const r = await call('POST', '/api/accounts', { cookie: C.admin, body: { name, account_type: 'asset', currency, current_balance: 0 } });
  if (r.status !== 201) { console.error('account create failed', name, r.status, r.json); process.exit(1); }
  return r.json.id;
}
const cash = await mkAccount('Cash' + stamp, 'USD');
const rev = await mkAccount('Revenue' + stamp, 'USD');
const eur = await mkAccount('EurBank' + stamp, 'EUR');
const arch = await mkAccount('Archived' + stamp, 'USD');
await call('PATCH', `/api/accounts/${arch}/transition`, { cookie: C.admin, body: { action: 'archived' } });

// BUG-3 workaround: customers cannot be created through the API.
const cust = (await db.query(
  "INSERT INTO customers (tenant_id,name,email) VALUES ($1,$2,$3) RETURNING id",
  [tenant, 'Acme', `acme${stamp}@c.io`]
)).rows[0].id;
console.log('fixtures ready (customer SQL-seeded — BUG-3)\n');

// ── TRANSACTIONS ──────────────────────────────────────────────────────────
console.log('── transactions ──');
const tBody = (o = {}) => ({ description: 'Sale', reference: 'R1', debit_account_id: cash, credit_account_id: rev, amount: 1000, currency: 'USD', transaction_date: '2026-07-26', type: 'journal', ...o });

const t1 = await call('POST', '/api/transactions', { cookie: C.accountant, body: tBody() });
rec('POST /api/transactions (accountant)', 201, t1.status, t1.status !== 201 ? JSON.stringify(t1.json).slice(0, 110) : '');
const txId = t1.json && t1.json.id;
rec('POST /api/transactions (viewer) denied', 403, (await call('POST', '/api/transactions', { cookie: C.viewer, body: tBody() })).status);
rec('GET /api/transactions (viewer)', 200, (await call('GET', '/api/transactions', { cookie: C.viewer })).status);
rec('GET /api/transactions/:id (viewer)', 200, (await call('GET', `/api/transactions/${txId}`, { cookie: C.viewer })).status);

// spec :38 — debit and credit must differ
const same = await call('POST', '/api/transactions', { cookie: C.accountant, body: tBody({ credit_account_id: cash }) });
recReject('SPEC :38 debit==credit rejected', same.status, same.status === 201 ? 'ACCEPTED — rule missing' : '');

// spec :39 — currencies must match
const mism = await call('POST', '/api/transactions', { cookie: C.accountant, body: tBody({ credit_account_id: eur }) });
recReject('SPEC :39 currency mismatch rejected', mism.status, mism.status === 201 ? 'ACCEPTED — rule missing' : '');

// spec :40 — amount > 0
recReject('SPEC :40 amount<=0 rejected', (await call('POST', '/api/transactions', { cookie: C.accountant, body: tBody({ amount: 0 }) })).status);

// spec :23 — archived accounts reject new transactions
const onArch = await call('POST', '/api/transactions', { cookie: C.accountant, body: tBody({ debit_account_id: arch }) });
rec('SPEC :23 archived account rejected', 409, onArch.status, onArch.status === 201 ? 'ACCEPTED — rule missing' : '');

// spec :42 — posting moves both balances
const before = await db.query('SELECT id,current_balance FROM accounts WHERE id = ANY($1)', [[cash, rev]]);
const post = await call('PATCH', `/api/transactions/${txId}/transition`, { cookie: C.accountant, body: { action: 'posted' } });
rec('PATCH transition draft->posted', 200, post.status, post.status !== 200 ? JSON.stringify(post.json).slice(0, 110) : '');
const after = await db.query('SELECT id,current_balance FROM accounts WHERE id = ANY($1)', [[cash, rev]]);
const bal = (rows, id) => Number((rows.find((r) => r.id === id) || {}).current_balance || 0);
recTrue('SPEC :42 debit balance moved', bal(after.rows, cash) !== bal(before.rows, cash),
  `${bal(before.rows, cash)} -> ${bal(after.rows, cash)}`);
recTrue('SPEC :42 credit balance moved', bal(after.rows, rev) !== bal(before.rows, rev),
  `${bal(before.rows, rev)} -> ${bal(after.rows, rev)}`);

// spec :41 — a posted transaction is immutable
const edit = await call('PUT', `/api/transactions/${txId}`, { cookie: C.accountant, body: { amount: 99999 } });
rec('SPEC :41 posted transaction immutable', 409, edit.status, edit.status === 200 ? 'EDIT ACCEPTED — rule missing' : '');

rec('PATCH transition posted->voided', 200, (await call('PATCH', `/api/transactions/${txId}/transition`, { cookie: C.accountant, body: { action: 'voided' } })).status);

// ── LEDGER ────────────────────────────────────────────────────────────────
console.log('\n── ledger ──');
const led = await db.query('SELECT COUNT(*)::int c FROM ledger_entries WHERE tenant_id=$1', [tenant]);
recTrue('SPEC :118 posting wrote ledger_entries', led.rows[0].c > 0, `${led.rows[0].c} rows`);
rec('GET /api/ledger/balance/:account', 200, (await call('GET', `/api/ledger/balance/${cash}`, { cookie: C.admin })).status);
rec('GET /api/ledger/entries/:account', 200, (await call('GET', `/api/ledger/entries/${cash}`, { cookie: C.admin })).status);
const le = await call('POST', '/api/ledger/entry', { cookie: C.admin, body: { debit_account: cash, credit_account: rev, amount_cents: 500, reference_type: 'payment', reference_id: txId, description: 'manual' } });
rec('POST /api/ledger/entry (admin)', 201, le.status, le.status >= 400 ? JSON.stringify(le.json).slice(0, 110) : '');
const pairId = le.json && le.json.data && le.json.data.pair_id;
rec('POST /api/ledger/reverse/:pairId', 200, (await call('POST', `/api/ledger/reverse/${pairId}`, { cookie: C.admin, body: { reason: 'test' } })).status);

// ── INVOICES ──────────────────────────────────────────────────────────────
console.log('\n── invoices ──');
const iBody = (o = {}) => ({ customer_id: cust, amount: 1000, currency: 'USD', issue_date: '2026-07-26', due_date: '2026-08-26', notes: 'n', ...o });
const i1 = await call('POST', '/api/invoices', { cookie: C.accountant, body: iBody() });
rec('POST /api/invoices (accountant)', 201, i1.status, i1.status !== 201 ? JSON.stringify(i1.json).slice(0, 110) : '');
const invId = i1.json && i1.json.id;
const i2 = await call('POST', '/api/invoices', { cookie: C.accountant, body: iBody({ amount: 2000 }) });
recTrue('SPEC :67 invoice_number assigned', !!(i1.json && i1.json.invoice_number), String(i1.json && i1.json.invoice_number));
recTrue('SPEC :67 invoice numbers sequential', !!(i1.json && i2.json && i1.json.invoice_number !== i2.json.invoice_number),
  `${i1.json && i1.json.invoice_number} vs ${i2.json && i2.json.invoice_number}`);
recReject('SPEC :68 invoice amount<=0 rejected', (await call('POST', '/api/invoices', { cookie: C.accountant, body: iBody({ amount: 0 }) })).status);
rec('GET /api/invoices (viewer)', 200, (await call('GET', '/api/invoices', { cookie: C.viewer })).status);
rec('GET /api/invoices/:id (viewer)', 200, (await call('GET', `/api/invoices/${invId}`, { cookie: C.viewer })).status);
rec('PUT /api/invoices/:id (accountant)', 200, (await call('PUT', `/api/invoices/${invId}`, { cookie: C.accountant, body: { notes: 'upd' } })).status);
rec('PATCH invoice draft->sent', 200, (await call('PATCH', `/api/invoices/${invId}/transition`, { cookie: C.accountant, body: { action: 'sent' } })).status);

// ── PAYMENTS ──────────────────────────────────────────────────────────────
console.log('\n── payments ──');
const p1 = await call('POST', '/api/payments', { cookie: C.accountant, body: { invoice_id: invId, amount: 400, currency: 'USD', method: 'card', paid_at: '2026-07-26', reference: 'P1' } });
rec('POST /api/payments partial (accountant)', 201, p1.status, p1.status !== 201 ? JSON.stringify(p1.json).slice(0, 110) : '');
let inv = await db.query('SELECT status FROM invoices WHERE id=$1', [invId]);
rec('invoice still unpaid after partial', 'sent', inv.rows[0] && inv.rows[0].status);

// spec :78 — payment cannot exceed outstanding
const over = await call('POST', '/api/payments', { cookie: C.accountant, body: { invoice_id: invId, amount: 999999, currency: 'USD', method: 'card' } });
recReject('SPEC :78 overpayment rejected', over.status, over.status === 201 ? 'ACCEPTED — rule missing' : '');

// spec :79 — currency must match invoice
const badCur = await call('POST', '/api/payments', { cookie: C.accountant, body: { invoice_id: invId, amount: 10, currency: 'EUR', method: 'card' } });
recReject('SPEC :79 payment currency mismatch rejected', badCur.status, badCur.status === 201 ? 'ACCEPTED — rule missing' : '');

// spec :80 — full payment flips invoice to paid
await call('POST', '/api/payments', { cookie: C.accountant, body: { invoice_id: invId, amount: 600, currency: 'USD', method: 'card' } });
inv = await db.query('SELECT status FROM invoices WHERE id=$1', [invId]);
rec('SPEC :80 invoice auto-paid when covered', 'paid', inv.rows[0] && inv.rows[0].status);
rec('GET /api/payments (viewer)', 200, (await call('GET', '/api/payments', { cookie: C.viewer })).status);
rec('GET /api/payments/:id (viewer)', 200, (await call('GET', `/api/payments/${p1.json && p1.json.id}`, { cookie: C.viewer })).status);

// ── EXPENSES ──────────────────────────────────────────────────────────────
console.log('\n── expenses ──');
const eBody = { title: 'Taxi', description: 'Taxi', category: 'travel', vendor: 'Uber', amount: 250, currency: 'USD', expense_date: '2026-07-26', debit_account_id: cash, credit_account_id: rev };
const e1 = await call('POST', '/api/expenses', { cookie: C.accountant, body: eBody });
rec('POST /api/expenses (accountant)', 201, e1.status, e1.status !== 201 ? JSON.stringify(e1.json).slice(0, 110) : '');
const expId = e1.json && e1.json.id;
rec('GET /api/expenses (viewer)', 200, (await call('GET', '/api/expenses', { cookie: C.viewer })).status);
rec('GET /api/expenses/:id (viewer)', 200, (await call('GET', `/api/expenses/${expId}`, { cookie: C.viewer })).status);
rec('PUT /api/expenses/:id (admin)', 200, (await call('PUT', `/api/expenses/${expId}`, { cookie: C.admin, body: { vendor: 'Lyft' } })).status);
rec('accountant cannot approve (separation of duties)', 403, (await call('PATCH', `/api/expenses/${expId}/transition`, { cookie: C.accountant, body: { action: 'approved' } })).status);

const ledBefore = (await db.query('SELECT COUNT(*)::int c FROM ledger_entries WHERE tenant_id=$1', [tenant])).rows[0].c;
const txBefore = (await db.query('SELECT COUNT(*)::int c FROM transactions WHERE tenant_id=$1', [tenant])).rows[0].c;
rec('PATCH expense submitted->approved (admin)', 200, (await call('PATCH', `/api/expenses/${expId}/transition`, { cookie: C.admin, body: { action: 'approved' } })).status);
const ledAfter = (await db.query('SELECT COUNT(*)::int c FROM ledger_entries WHERE tenant_id=$1', [tenant])).rows[0].c;
const txAfter = (await db.query('SELECT COUNT(*)::int c FROM transactions WHERE tenant_id=$1', [tenant])).rows[0].c;
recTrue('SPEC :95 approving an expense posts to the ledger', ledAfter > ledBefore || txAfter > txBefore,
  `ledger ${ledBefore}->${ledAfter}, tx ${txBefore}->${txAfter}`);
rec('PATCH expense approved->reimbursed', 200, (await call('PATCH', `/api/expenses/${expId}/transition`, { cookie: C.admin, body: { action: 'reimbursed' } })).status);

// spec :94 — reimburse requires prior approval
const e2 = await call('POST', '/api/expenses', { cookie: C.accountant, body: eBody });
rec('SPEC :94 cannot reimburse an unapproved expense', 400,
  (await call('PATCH', `/api/expenses/${e2.json && e2.json.id}/transition`, { cookie: C.admin, body: { action: 'reimbursed' } })).status);

// ── summary ───────────────────────────────────────────────────────────────
const pass = R.filter((r) => r.pass).length;
console.log(`\n═══ TIER 2: ${pass}/${R.length} passed ═══`);
const fails = R.filter((r) => !r.pass);
if (fails.length) { console.log('\nFAILURES:'); for (const f of fails) console.log(`  ${f.name}  [want ${f.expected}, got ${f.actual}] ${f.note}`); }
await db.end();
