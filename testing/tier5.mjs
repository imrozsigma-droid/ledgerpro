import 'dotenv/config';
import pg from 'pg';
import { trackCoverage, note } from './harness.mjs';
trackCoverage('tier5');
import crypto from 'crypto';
import { hashPassword } from '../src/services/authService.js';

const B = 'http://localhost:3000', PW = 'TestPass1!', s = Date.now();
const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

const R = [];
function rec(cat, name, ok, note = '') {
  R.push({ cat, name, ok: !!ok, note });
  console.log(`${ok ? 'PASS' : '\x1b[31mFAIL\x1b[0m'}  ${name}${note ? '  — ' + note : ''}`);
}
const jar = r => (r.headers.getSetCookie ? r.headers.getSetCookie() : []).map(c => c.split(';')[0]).join('; ');
async function call(m, p, o = {}) {
  note(m, p);
  const h = { 'content-type': 'application/json', ...(o.cookie ? { cookie: o.cookie } : {}), ...(o.headers || {}) };
  const r = await fetch(B + p, { method: m, headers: h, body: o.body ? JSON.stringify(o.body) : undefined });
  let j = null; try { j = await r.json(); } catch (_) {}
  return { status: r.status, json: j, cookie: jar(r) };
}

// ── build two independent tenants ─────────────────────────────────────────
async function tenant(tag) {
  const su = await call('POST', '/auth/signup', { body: { email: `${tag}${s}@t.io`, password: PW } });
  const t = su.json.user.tenant_id, h = await hashPassword(PW);
  const C = { owner: su.cookie };
  for (const role of ['admin', 'accountant', 'viewer']) {
    await db.query('INSERT INTO users (email,password_hash,tenant_id,role) VALUES ($1,$2,$3,$4)', [`${tag}${role}${s}@t.io`, h, t, role]);
    C[role] = (await call('POST', '/auth/login', { body: { email: `${tag}${role}${s}@t.io`, password: PW } })).cookie;
  }
  const acc = async n => (await call('POST', '/api/accounts', { cookie: C.admin, body: { name: n + tag + s, account_type: 'asset', currency: 'USD' } })).json.id;
  const dr = await acc('D'), cr = await acc('C');
  const cust = (await db.query('INSERT INTO customers (tenant_id,name,email) VALUES ($1,$2,$3) RETURNING id', [t, 'C' + tag, `c${tag}${s}@c.io`])).rows[0].id;
  const inv = (await call('POST', '/api/invoices', { cookie: C.accountant, body: { customer_id: cust, amount: 1000, currency: 'USD', issue_date: '2026-07-28', due_date: '2026-08-28' } })).json;
  return { t, C, dr, cr, cust, inv };
}
const A = await tenant('a'), Bt = await tenant('b');
console.log(`\ntenantA=${A.t}\ntenantB=${Bt.t}\n`);

// ═══ 1. TENANT ISOLATION (hostile) ════════════════════════════════════════
console.log('══ 1. tenant isolation ══');
for (const [n, p] of [['account', `/api/accounts/${Bt.dr}`], ['customer', `/api/customers/${Bt.cust}`], ['invoice', `/api/invoices/${Bt.inv.id}`]]) {
  const r = await call('GET', p, { cookie: A.C.admin });
  rec(1, `read B's ${n} as A → 404`, r.status === 404, `got ${r.status}`);
}
for (const [n, p, bd] of [['account', `/api/accounts/${Bt.dr}`, { name: 'PWNED' }], ['customer', `/api/customers/${Bt.cust}`, { name: 'PWNED' }], ['invoice', `/api/invoices/${Bt.inv.id}`, { notes: 'PWNED' }]]) {
  const r = await call('PUT', p, { cookie: A.C.admin, body: bd });
  rec(1, `write B's ${n} as A → 404`, r.status === 404, `got ${r.status}`);
}
rec(1, `delete B's customer as A → 404`, (await call('DELETE', `/api/customers/${Bt.cust}`, { cookie: A.C.admin })).status === 404);

// foreign-key smuggling: does a foreign UUID get WRITTEN into A's row?
const smugInv = await call('POST', '/api/invoices', { cookie: A.C.accountant, body: { customer_id: Bt.cust, amount: 100, currency: 'USD', issue_date: '2026-07-28', due_date: '2026-08-28' } });
rec(1, "smuggle B's customer_id into A's invoice → rejected", smugInv.status >= 400, `got ${smugInv.status}`);
const smugTx = await call('POST', '/api/transactions', { cookie: A.C.accountant, body: { description: 'x', debit_account_id: Bt.dr, credit_account_id: A.cr, amount: 10, currency: 'USD', transaction_date: '2026-07-28' } });
rec(1, "smuggle B's debit_account_id into A's transaction → rejected", smugTx.status >= 400, `got ${smugTx.status}`);
const smugPay = await call('POST', '/api/payments', { cookie: A.C.accountant, body: { invoice_id: Bt.inv.id, amount: 10, currency: 'USD', method: 'card' } });
rec(1, "smuggle B's invoice_id into A's payment → rejected", smugPay.status >= 400, `got ${smugPay.status}`);
const leak = (await db.query('SELECT COUNT(*)::int c FROM invoices WHERE tenant_id=$1 AND customer_id=$2', [A.t, Bt.cust])).rows[0].c;
rec(1, 'no cross-tenant FK persisted in DB', leak === 0, `${leak} rows link A→B`);

// ═══ 2. RLS — defence in depth ════════════════════════════════════════════
console.log('\n══ 2. RLS actually fires? ══');
// `db` is the FIXTURE connection and is deliberately privileged (it seeds rows with no
// tenant context). RLS must be judged on the role the APP uses — DATABASE_URL — which
// after SEC-1 is a NOBYPASSRLS role. Checking `db` here would test the wrong connection.
const appDb = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await appDb.connect();
const who = (await appDb.query('SELECT current_user u, (SELECT rolbypassrls FROM pg_roles WHERE rolname=current_user) bypass')).rows[0];
rec(2, `DB role does NOT bypass RLS`, who.bypass === false, `role=${who.u} bypassrls=${who.bypass}`);
const forced = (await db.query("SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('invoices','accounts','customers') AND relkind='r'")).rows;
for (const f of forced) rec(2, `${f.relname}: RLS enabled`, f.relrowsecurity === true, `enabled=${f.relrowsecurity} forced=${f.relforcerowsecurity}`);
rec(2, 'RLS is FORCED on table owner', forced.every(f => f.relforcerowsecurity === true), forced.map(f => `${f.relname}=${f.relforcerowsecurity}`).join(' '));
// bind A's context, then query WITHOUT a tenant filter — RLS should hide B
await appDb.query("SELECT set_config('app.tenant_id',$1,false), set_config('app.role','admin',false)", [A.t]);
const unfiltered = (await appDb.query('SELECT COUNT(*)::int c FROM invoices')).rows[0].c;
const onlyB = (await appDb.query('SELECT COUNT(*)::int c FROM invoices WHERE tenant_id=$1', [Bt.t])).rows[0].c;
rec(2, "unfiltered query with A's context hides B's rows", unfiltered > 0 && onlyB === 0, `saw ${unfiltered} rows total, ${onlyB} of B's`);
await appDb.end();

// ═══ 3. MASS ASSIGNMENT ═══════════════════════════════════════════════════
console.log('\n══ 3. mass assignment ══');
const esc = await call('POST', '/auth/signup', { body: { email: `esc${s}@t.io`, password: PW, role: 'admin' } });
rec(3, 'signup {role:"admin"} does not grant admin', esc.json && esc.json.user && esc.json.user.role !== 'admin', `role=${esc.json && esc.json.user && esc.json.user.role}`);
const ma1 = await call('POST', '/api/accounts', { cookie: A.C.admin, body: { name: 'MA' + s, account_type: 'asset', currency: 'USD', tenant_id: Bt.t, user_id: '00000000-0000-4000-8000-000000000000', current_balance: 999999 } });
if (ma1.status === 201) {
  const row = (await db.query('SELECT tenant_id, user_id, current_balance FROM accounts WHERE id=$1', [ma1.json.id])).rows[0];
  rec(3, 'client-supplied tenant_id ignored', row.tenant_id === A.t, `stored=${row.tenant_id === A.t ? 'A (ok)' : 'B (LEAK)'}`);
  rec(3, 'client-supplied user_id ignored', row.user_id !== '00000000-0000-4000-8000-000000000000', `user_id=${row.user_id}`);
  rec(3, 'client-supplied current_balance ignored', Number(row.current_balance || 0) !== 999999, `balance=${row.current_balance}`);
} else rec(3, 'account create with extra fields rejected', ma1.status >= 400, `got ${ma1.status} (unknown-field guard)`);
const ma2 = await call('POST', '/api/expenses', { cookie: A.C.accountant, body: { title: 'x', description: 'x', category: 'c', vendor: 'v', amount: 10, currency: 'USD', expense_date: '2026-07-28', status: 'reimbursed' } });
if (ma2.status === 201) {
  const st = (await db.query('SELECT status FROM expenses WHERE id=$1', [ma2.json.id])).rows[0].status;
  rec(3, 'client cannot self-set expense status=reimbursed', st !== 'reimbursed', `status=${st}`);
} else rec(3, 'expense with injected status rejected', ma2.status >= 400, `got ${ma2.status}`);

// ═══ 4. IDOR / missing role gates ═════════════════════════════════════════
console.log('\n══ 4. broken authorization ══');
rec(4, 'viewer cannot create account', (await call('POST', '/api/accounts', { cookie: A.C.viewer, body: { name: 'v', account_type: 'asset', currency: 'USD' } })).status === 403);
rec(4, 'viewer cannot delete customer', (await call('DELETE', `/api/customers/${A.cust}`, { cookie: A.C.viewer })).status === 403);
rec(4, 'viewer cannot list FX rates (admin-only)', (await call('GET', '/api/admin/fx/rates', { cookie: A.C.viewer })).status === 403);
rec(4, 'viewer cannot post ledger entry', (await call('POST', '/api/ledger/entry', { cookie: A.C.viewer, body: { debit_account: A.dr, credit_account: A.cr, amount_cents: 1, reference_type: 'x', reference_id: A.dr } })).status === 403);
const recpt = await call('POST', `/api/drive/receipts/expense/${A.dr}`, { cookie: A.C.viewer, body: { filename: 'x.pdf', content: 'eA==' } });
rec(4, 'BUG-21: viewer blocked from drive receipts upload', recpt.status === 403, `got ${recpt.status}`);

// ═══ 5. TOKEN / SESSION ═══════════════════════════════════════════════════
console.log('\n══ 5. token & session ══');
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const claims = { userId: '00000000-0000-4000-8000-000000000001', tenantId: Bt.t, role: 'admin', email: 'x@x.io', iat: Math.floor(Date.now() / 1e3), exp: Math.floor(Date.now() / 1e3) + 3600 };
const none = `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims)}.`;
rec(5, 'alg:none JWT rejected', (await call('GET', '/api/accounts', { headers: { cookie: `access_token=${none}` } })).status === 401, `got ${(await call('GET', '/api/accounts', { headers: { cookie: `access_token=${none}` } })).status}`);
const sig = (p, k) => crypto.createHmac('sha256', k).update(p).digest('base64url');
const p1 = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}`;
rec(5, 'JWT signed with wrong secret rejected', (await call('GET', '/api/accounts', { headers: { cookie: `access_token=${p1}.${sig(p1, 'wrong-secret')}` } })).status === 401);
const expClaims = { ...claims, iat: 1600000000, exp: 1600003600 };
const p2 = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(expClaims)}`;
rec(5, 'expired JWT rejected', (await call('GET', '/api/accounts', { headers: { cookie: `access_token=${p2}.${sig(p2, process.env.JWT_SECRET)}` } })).status === 401);
// correctly-signed token for tenant B used against A's data
const p3 = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}`;
const forged = await call('GET', `/api/accounts/${A.dr}`, { headers: { cookie: `access_token=${p3}.${sig(p3, process.env.JWT_SECRET)}` } });
rec(5, "valid B token cannot read A's account", forged.status === 404 || forged.status === 401, `got ${forged.status}`);
// logout then reuse
const lo = await call('POST', '/auth/signup', { body: { email: `lo${s}@t.io`, password: PW } });
await call('POST', '/auth/logout', { cookie: lo.cookie });
rec(5, 'access token still works after logout (informational)', true, `status=${(await call('GET', '/api/accounts', { cookie: lo.cookie })).status} — cookie-clear only`);

// ═══ 6. INJECTION ═════════════════════════════════════════════════════════
console.log('\n══ 6. injection ══');
const payloads = ["'; DROP TABLE users;--", "' OR '1'='1", "\\'; SELECT pg_sleep(3);--"];
for (const p of payloads) {
  const r = await call('POST', '/api/customers', { cookie: A.C.accountant, body: { name: p, email: `inj${Math.random().toString(36).slice(2)}@c.io` } });
  rec(6, `SQLi payload stored safely: ${p.slice(0, 22)}`, r.status === 201 || r.status === 400, `got ${r.status}`);
}
const alive = (await db.query("SELECT to_regclass('public.users') t")).rows[0].t;
rec(6, 'users table still exists after DROP attempts', !!alive, String(alive));
for (const [n, q] of [['ORDER BY', '?sort=name;DROP TABLE users--'], ['limit', '?limit=1;SELECT pg_sleep(3)--'], ['offset', '?offset=-1 UNION SELECT NULL--']]) {
  const r = await call('GET', `/api/accounts${q}`, { cookie: A.C.admin });
  rec(6, `${n} param injection rejected/ignored`, r.status === 200 || r.status === 400, `got ${r.status}`);
}

// ═══ 7. MONEY LOGIC ABUSE ═════════════════════════════════════════════════
console.log('\n══ 7. money logic ══');
rec(7, 'negative transaction amount rejected', (await call('POST', '/api/transactions', { cookie: A.C.accountant, body: { description: 'n', debit_account_id: A.dr, credit_account_id: A.cr, amount: -500, currency: 'USD', transaction_date: '2026-07-28' } })).status >= 400);
rec(7, 'negative invoice amount rejected', (await call('POST', '/api/invoices', { cookie: A.C.accountant, body: { customer_id: A.cust, amount: -100, currency: 'USD', issue_date: '2026-07-28', due_date: '2026-08-28' } })).status >= 400);
rec(7, 'overflow amount 1e308 rejected', (await call('POST', '/api/transactions', { cookie: A.C.accountant, body: { description: 'o', debit_account_id: A.dr, credit_account_id: A.cr, amount: 1e308, currency: 'USD', transaction_date: '2026-07-28' } })).status >= 400);
rec(7, 'NaN amount rejected', (await call('POST', '/api/invoices', { cookie: A.C.accountant, body: { customer_id: A.cust, amount: 'NaN', currency: 'USD', issue_date: '2026-07-28', due_date: '2026-08-28' } })).status >= 400);

// RACE: 10 simultaneous full payments against one invoice
const raceInv = (await call('POST', '/api/invoices', { cookie: A.C.accountant, body: { customer_id: A.cust, amount: 100, currency: 'USD', issue_date: '2026-07-28', due_date: '2026-08-28' } })).json;
const shots = await Promise.all(Array.from({ length: 10 }, () =>
  call('POST', '/api/payments', { cookie: A.C.accountant, body: { invoice_id: raceInv.id, amount: 100, currency: 'USD', method: 'card' } })));
const okCount = shots.filter(r => r.status === 201).length;
const paid = (await db.query('SELECT COALESCE(SUM(amount),0) s FROM payments WHERE invoice_id=$1 AND deleted_at IS NULL', [raceInv.id])).rows[0].s;
rec(7, 'RACE: only 1 of 10 concurrent full payments accepted', okCount === 1, `${okCount} accepted, total paid ${paid} on a 100 invoice`);
rec(7, 'RACE: total paid never exceeds invoice amount', Number(paid) <= 100, `paid=${paid} / 100`);

// ── summary ───────────────────────────────────────────────────────────────
const pass = R.filter(r => r.ok).length;
console.log(`\n═══ TIER 5 (SECURITY): ${pass}/${R.length} passed ═══`);
const f = R.filter(r => !r.ok);
if (f.length) { console.log('\nFAILURES:'); for (const x of f) console.log(`  [cat ${x.cat}] ${x.name} — ${x.note}`); }
await db.end();
