import 'dotenv/config';
import pg from 'pg';
import { trackCoverage, note } from './harness.mjs';
trackCoverage('tier1');
import { hashPassword } from '../src/services/authService.js';

const BASE = 'http://localhost:3000';
const PW = 'TestPass1!';
const stamp = Date.now();

const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

const results = [];
function rec(tier, name, expected, actual, note = '') {
  const pass = expected === actual;
  results.push({ tier, name, expected, actual, pass, note });
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${expected}|${actual}]  ${name}${note ? '  — ' + note : ''}`);
  return pass;
}

function jar(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return raw.map((c) => c.split(';')[0]).join('; ');
}

async function call(method, path, { cookie, body } = {}) {
  note(method, path);
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch (_) {}
  return { status: res.status, json, cookie: jar(res) };
}

// ── Auth setup ────────────────────────────────────────────────────────────
const ownerEmail = `owner${stamp}@t.io`;
const su = await call('POST', '/auth/signup', { body: { email: ownerEmail, password: PW, first_name: 'O', last_name: 'W' } });
if (su.status !== 201) { console.error('signup failed', su.status, su.json); process.exit(1); }
const tenant = su.json.user.tenant_id;
console.log(`\ntenant = ${tenant}\nowner role = ${su.json.user.role}\n`);

// WORKAROUND: the API has no member-creation path, so admin/accountant/viewer
// are seeded straight into the same tenant. Logins below still go through /auth/login.
const hash = await hashPassword(PW);
const users = { owner: { email: ownerEmail, cookie: su.cookie } };
for (const role of ['admin', 'accountant', 'viewer']) {
  const email = `${role}${stamp}@t.io`;
  await db.query(
    'INSERT INTO users (email, password_hash, tenant_id, role, first_name, last_name) VALUES ($1,$2,$3,$4,$5,$6)',
    [email, hash, tenant, role, role, 'U']
  );
  const li = await call('POST', '/auth/login', { body: { email, password: PW } });
  if (li.status !== 200) { console.error(`login failed for ${role}`, li.status, li.json); process.exit(1); }
  users[role] = { email, cookie: li.cookie };
}
console.log('roles ready:', Object.keys(users).join(', '), '\n');

const C = (r) => users[r].cookie;

// ── TIER 1: accounts ──────────────────────────────────────────────────────
console.log('── accounts ──');

// create: admin only
const mk = await call('POST', '/api/accounts', { cookie: C('admin'), body: { name: 'Cash', account_type: 'asset', currency: 'USD', current_balance: 0 } });
rec(1, 'POST /api/accounts (admin)', 201, mk.status);
if (mk.status !== 201) console.log('   ↳ BODY:', JSON.stringify(mk.json));
const acctId = mk.json && mk.json.id;

for (const r of ['owner', 'accountant', 'viewer']) {
  const d = await call('POST', '/api/accounts', { cookie: C(r), body: { name: 'X', account_type: 'asset', currency: 'USD' } });
  rec(1, `POST /api/accounts (${r}) denied`, 403, d.status);
}

for (const r of ['owner', 'admin', 'accountant', 'viewer']) {
  const l = await call('GET', '/api/accounts', { cookie: C(r) });
  rec(1, `GET /api/accounts (${r})`, 200, l.status);
}
rec(1, 'GET /api/accounts (no auth) denied', 401, (await call('GET', '/api/accounts')).status);

rec(1, 'GET /api/accounts/:id (viewer)', 200, (await call('GET', `/api/accounts/${acctId}`, { cookie: C('viewer') })).status);

// update: owner, admin
for (const r of ['owner', 'admin']) {
  const u = await call('PUT', `/api/accounts/${acctId}`, { cookie: C(r), body: { name: 'Cash ' + r } });
  rec(1, `PUT /api/accounts/:id (${r})`, 200, u.status);
}
for (const r of ['accountant', 'viewer']) {
  rec(1, `PUT /api/accounts/:id (${r}) denied`, 403, (await call('PUT', `/api/accounts/${acctId}`, { cookie: C(r), body: { name: 'nope' } })).status);
}

// transition: owner, admin — active -> archived
const tr = await call('PATCH', `/api/accounts/${acctId}/transition`, { cookie: C('owner'), body: { action: 'archived' } });
rec(1, 'PATCH /api/accounts/:id/transition (owner)', 200, tr.status, tr.json && tr.json.error ? JSON.stringify(tr.json).slice(0, 90) : '');
rec(1, 'PATCH transition (viewer) denied', 403, (await call('PATCH', `/api/accounts/${acctId}/transition`, { cookie: C('viewer'), body: { action: 'archived' } })).status);

// delete: admin
const del = await call('POST', '/api/accounts', { cookie: C('admin'), body: { name: 'Temp', account_type: 'asset', currency: 'USD' } });
rec(1, 'DELETE /api/accounts/:id (viewer) denied', 403, (await call('DELETE', `/api/accounts/${del.json && del.json.id}`, { cookie: C('viewer') })).status);
rec(1, 'DELETE /api/accounts/:id (admin)', 200, (await call('DELETE', `/api/accounts/${del.json && del.json.id}`, { cookie: C('admin') })).status);

// ── TIER 1: customers ─────────────────────────────────────────────────────
console.log('\n── customers ──');

const cu = await call('POST', '/api/customers', { cookie: C('accountant'), body: { name: 'Acme', email: `acme${stamp}@c.io`, tax_id: 'TAX-123', billing_address: '1 St' } });
rec(1, 'POST /api/customers (accountant)', 201, cu.status);
if (cu.status !== 201) console.log('   ↳ BODY:', JSON.stringify(cu.json));
const custId = cu.json && cu.json.id;

for (const r of ['owner', 'viewer']) {
  rec(1, `POST /api/customers (${r}) denied`, 403, (await call('POST', '/api/customers', { cookie: C(r), body: { name: 'X', email: `x${stamp}${r}@c.io` } })).status);
}

for (const r of ['owner', 'admin', 'accountant', 'viewer']) {
  rec(1, `GET /api/customers (${r})`, 200, (await call('GET', '/api/customers', { cookie: C(r) })).status);
}
rec(1, 'GET /api/customers/:id (viewer)', 200, (await call('GET', `/api/customers/${custId}`, { cookie: C('viewer') })).status);

for (const r of ['accountant', 'admin']) {
  rec(1, `PUT /api/customers/:id (${r})`, 200, (await call('PUT', `/api/customers/${custId}`, { cookie: C(r), body: { name: 'Acme ' + r } })).status);
}
for (const r of ['owner', 'viewer']) {
  rec(1, `PUT /api/customers/:id (${r}) denied`, 403, (await call('PUT', `/api/customers/${custId}`, { cookie: C(r), body: { name: 'no' } })).status);
}

const ct = await call('PATCH', `/api/customers/${custId}/transition`, { cookie: C('accountant'), body: { action: 'archived' } });
rec(1, 'PATCH /api/customers/:id/transition REMOVED', 404, ct.status, ct.json && ct.json.error ? JSON.stringify(ct.json).slice(0, 90) : '');

const cd = await call('POST', '/api/customers', { cookie: C('admin'), body: { name: 'Tmp', email: `tmp${stamp}@c.io` } });
rec(1, 'DELETE /api/customers/:id (accountant) denied', 403, (await call('DELETE', `/api/customers/${cd.json && cd.json.id}`, { cookie: C('accountant') })).status);
rec(1, 'DELETE /api/customers/:id (admin)', 200, (await call('DELETE', `/api/customers/${cd.json && cd.json.id}`, { cookie: C('admin') })).status);

// ── Tenant isolation ──────────────────────────────────────────────────────
console.log('\n── tenant isolation ──');
const o2 = await call('POST', '/auth/signup', { body: { email: `other${stamp}@t.io`, password: PW } });
rec(1, 'cross-tenant GET /api/accounts/:id → 404', 404, (await call('GET', `/api/accounts/${acctId}`, { cookie: o2.cookie })).status);
rec(1, 'cross-tenant GET /api/customers/:id → 404', 404, (await call('GET', `/api/customers/${custId}`, { cookie: o2.cookie })).status);
const iso = await call('GET', '/api/accounts', { cookie: o2.cookie });
rec(1, 'cross-tenant list is empty', 0, (iso.json && (iso.json.data || iso.json.accounts || iso.json.items) || []).length);

// ── summary ───────────────────────────────────────────────────────────────
const pass = results.filter((r) => r.pass).length;
console.log(`\n═══ TIER 1: ${pass}/${results.length} passed ═══`);
if (pass !== results.length) {
  console.log('\nFAILURES:');
  for (const r of results.filter((x) => !x.pass)) console.log(`  ${r.name}  expected ${r.expected}, got ${r.actual} ${r.note}`);
}
await db.end();
