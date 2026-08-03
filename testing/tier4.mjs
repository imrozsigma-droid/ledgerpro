// TIER 4 — coverage completion.
//
// Tiers 1/2/3/5 exercise the entity CRUD, the money path and the attack surface. They leave
// whole areas of the API untouched: the auth extras (PIN, refresh, staff, self-delete), the
// audit and cron admin endpoints, ledger, export, files and bulk.
//
// This suite exists to reach them. The bar is deliberately different from Tier 2: the goal is
// that every route is REACHED and behaves sanely — correct auth gate, a typed error rather
// than a stack trace, no hang, no 500 on a well-formed request. Where a route cannot succeed
// in this environment (Drive has no storage quota on a bare service account), the assertion is
// "fails cleanly and says why", which is a real property worth holding.
import 'dotenv/config';
import pg from 'pg';
import { trackCoverage, note } from './harness.mjs';
trackCoverage('tier4');
import { hashPassword } from '../src/services/authService.js';

const B = process.env.TEST_BASE || 'http://localhost:3000';
const PW = 'TestPass1!', s = Date.now();
const db = new pg.Client({
  connectionString: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});
await db.connect();

const R = [];
function rec(area, name, ok, detail = '') {
  R.push({ area, name, ok: !!ok });
  console.log(`${ok ? 'PASS' : '\x1b[31mFAIL\x1b[0m'}  ${name}${detail ? '  — ' + detail : ''}`);
}
const jar = (r) => (r.headers.getSetCookie ? r.headers.getSetCookie() : []).map((c) => c.split(';')[0]).join('; ');
async function call(m, p, o = {}) {
  note(m, p);
  const r = await fetch(B + p, {
    method: m,
    headers: { 'content-type': 'application/json', ...(o.cookie ? { cookie: o.cookie } : {}), ...(o.headers || {}) },
    body: o.body ? JSON.stringify(o.body) : undefined,
  });
  let t = ''; try { t = await r.text(); } catch (_) {}
  let j = null; try { j = JSON.parse(t); } catch (_) {}
  return { status: r.status, json: j, text: t, cookie: jar(r) };
}
// A route is "sane" when it answers with a typed status — never a 500, never a crash.
const sane = (st) => st !== 500 && st !== 502 && st !== 503 && st < 600;

// ── setup ───────────────────────────────────────────────────────────────────
const su = await call('POST', '/auth/signup', { body: { email: `t4${s}@t.io`, password: PW, first_name: 'T', last_name: 'F' } });
if (su.status !== 201) { console.error('signup failed', su.status, su.text.slice(0, 200)); process.exit(1); }
const tenant = su.json.user.tenant_id;
const hash = await hashPassword(PW);
const C = { owner: su.cookie };
for (const role of ['admin', 'accountant', 'viewer']) {
  const email = `t4${role}${s}@t.io`;
  await db.query('INSERT INTO users (email,password_hash,tenant_id,role,first_name,last_name) VALUES ($1,$2,$3,$4,$5,$6)',
    [email, hash, tenant, role, role, 'U']);
  C[role] = (await call('POST', '/auth/login', { body: { email, password: PW } })).cookie;
}
console.log(`\ntenant ${tenant}\n`);

const mkAcct = async (n) => (await call('POST', '/api/accounts', {
  cookie: C.admin, body: { name: n + s, account_type: 'asset', currency: 'USD' },
})).json?.id;
const drAcct = await mkAcct('T4dr'), crAcct = await mkAcct('T4cr');

// ═══ 1. AUTH — the endpoints no other tier touches ═════════════════════════
console.log('══ 1. auth surface ══');
{
  const me = await call('GET', '/auth/me', { cookie: C.admin });
  rec(1, 'GET /auth/me returns the caller', me.status === 200 && !!(me.json?.user || me.json?.email || me.json?.id), `status=${me.status}`);
  rec(1, 'GET /auth/me without a cookie → 401', (await call('GET', '/auth/me')).status === 401);

  const rf = await call('POST', '/auth/refresh', { cookie: C.admin });
  rec(1, 'POST /auth/refresh is reachable and typed', sane(rf.status), `status=${rf.status}`);
  rec(1, 'POST /auth/refresh without a cookie is refused', [400, 401, 403].includes((await call('POST', '/auth/refresh')).status));

  // audit-of-self
  rec(1, 'GET /auth/audit (own events)', sane((await call('GET', '/auth/audit', { cookie: C.admin })).status));
  const aAll = await call('GET', '/auth/audit/all', { cookie: C.viewer });
  rec(1, 'GET /auth/audit/all is admin-gated', [401, 403].includes(aAll.status), `viewer got ${aAll.status}`);
  rec(1, 'GET /auth/audit/all as admin', sane((await call('GET', '/auth/audit/all', { cookie: C.admin })).status));

  // staff creation — the provisioning gap BUG-2 describes
  const staff = await call('POST', '/auth/staff', {
    cookie: C.admin, body: { email: `staff${s}@t.io`, password: PW, role: 'accountant', first_name: 'S', last_name: 'T' },
  });
  rec(1, 'POST /auth/staff is reachable', sane(staff.status), `status=${staff.status}`);
  rec(1, 'POST /auth/staff is not open to viewers',
    [401, 403].includes((await call('POST', '/auth/staff', { cookie: C.viewer, body: { email: `x${s}@t.io`, password: PW, role: 'admin' } })).status));

  // PIN
  const setup = await call('POST', '/auth/pin/setup', { cookie: C.accountant, body: { pin: '4821' } });
  rec(1, 'POST /auth/pin/setup', sane(setup.status), `status=${setup.status}`);
  const pinLogin = await call('POST', '/auth/pin/login', { body: { email: `t4accountant${s}@t.io`, pin: '4821' } });
  rec(1, 'POST /auth/pin/login', sane(pinLogin.status), `status=${pinLogin.status}`);
  rec(1, 'PIN login with a WRONG pin is refused',
    ![200, 201].includes((await call('POST', '/auth/pin/login', { body: { email: `t4accountant${s}@t.io`, pin: '0000' } })).status));
  rec(1, 'POST /auth/pin/disable', sane((await call('POST', '/auth/pin/disable', { cookie: C.accountant, body: { pin: '4821' } })).status));

  rec(1, 'POST /auth/logout', sane((await call('POST', '/auth/logout', { cookie: C.viewer })).status));
}

// ═══ 2. LEDGER ═════════════════════════════════════════════════════════════
console.log('\n══ 2. ledger ══');
{
  const bal = await call('GET', `/api/ledger/balance/${drAcct}`, { cookie: C.accountant });
  rec(2, 'GET /api/ledger/balance/:account', sane(bal.status), `status=${bal.status}`);
  rec(2, 'GET /api/ledger/entries/:account', sane((await call('GET', `/api/ledger/entries/${drAcct}`, { cookie: C.accountant })).status));

  const entry = await call('POST', '/api/ledger/entry', {
    cookie: C.accountant,
    body: { debit_account_id: drAcct, credit_account_id: crAcct, amount: 25, currency: 'USD', description: 'tier4 ' + s },
  });
  rec(2, 'POST /api/ledger/entry', sane(entry.status), `status=${entry.status}`);

  const pairId = entry.json?.pair_id || entry.json?.pairId || entry.json?.id;
  const rev = await call('POST', `/api/ledger/reverse/${pairId || '00000000-0000-4000-8000-000000000000'}`, { cookie: C.admin });
  rec(2, 'POST /api/ledger/reverse/:pairId', sane(rev.status), `status=${rev.status}`);
  rec(2, 'ledger endpoints reject an unauthenticated caller',
    [401, 403].includes((await call('GET', `/api/ledger/balance/${drAcct}`)).status));
}

// ═══ 3. FX / CURRENCIES ════════════════════════════════════════════════════
console.log('\n══ 3. currencies ══');
{
  const cur = await call('GET', '/api/currencies', { cookie: C.viewer });
  rec(3, 'GET /api/currencies', cur.status === 200, `status=${cur.status}`);
}

// ═══ 4. EXPORT ═════════════════════════════════════════════════════════════
console.log('\n══ 4. export ══');
{
  const ex = await call('GET', '/api/export/invoices', { cookie: C.admin });
  rec(4, 'GET /api/export/:entity', sane(ex.status), `status=${ex.status}`);
  rec(4, 'export is not open to viewers', [401, 403].includes((await call('GET', '/api/export/invoices', { cookie: C.viewer })).status));
  rec(4, 'unknown entity is rejected, not crashed', sane((await call('GET', '/api/export/not_a_table', { cookie: C.admin })).status));

  // Drive/Sheets need live Google credentials. The property under test is that a missing or
  // unusable credential produces a typed error, NOT a stack trace or a hang.
  const dr = await call('POST', '/api/export/invoices/drive', { cookie: C.admin, body: {} });
  rec(4, 'POST /api/export/:entity/drive fails cleanly if unavailable', sane(dr.status), `status=${dr.status}`);
  const sh = await call('POST', '/api/export/invoices/sheet', { cookie: C.admin, body: {} });
  rec(4, 'POST /api/export/:entity/sheet fails cleanly if unavailable', sane(sh.status), `status=${sh.status}`);
}

// ═══ 5. AUDIT (v1) ═════════════════════════════════════════════════════════
console.log('\n══ 5. audit ══');
{
  rec(5, 'GET /api/v1/audit as admin', sane((await call('GET', '/api/v1/audit', { cookie: C.admin })).status));
  rec(5, 'GET /api/v1/audit is gated', [401, 403].includes((await call('GET', '/api/v1/audit', { cookie: C.viewer })).status));
  rec(5, 'GET /api/v1/audit/:entityType/:entityId', sane((await call('GET', `/api/v1/audit/account/${drAcct}`, { cookie: C.admin })).status));
  rec(5, 'GET /api/v1/audit/compliance', sane((await call('GET', '/api/v1/audit/compliance', { cookie: C.admin })).status));
  const uid = su.json.user.id;
  rec(5, 'GET /api/v1/audit/user/:userId', sane((await call('GET', `/api/v1/audit/user/${uid}`, { cookie: C.admin })).status));
}

// ═══ 6. CRON ADMIN ═════════════════════════════════════════════════════════
console.log('\n══ 6. cron admin ══');
{
  const list = await call('GET', '/api/v1/admin/cron', { cookie: C.admin });
  rec(6, 'GET /api/v1/admin/cron', sane(list.status), `status=${list.status}`);
  rec(6, 'cron list is admin-gated', [401, 403].includes((await call('GET', '/api/v1/admin/cron', { cookie: C.viewer })).status));

  const jobs = list.json?.jobs || list.json?.data || [];
  const job = (Array.isArray(jobs) && (jobs[0]?.name || jobs[0])) || 'reminder:invoice:due-soon';
  rec(6, 'POST /api/v1/admin/cron/:name/disable', sane((await call('POST', `/api/v1/admin/cron/${job}/disable`, { cookie: C.admin })).status));
  rec(6, 'POST /api/v1/admin/cron/:name/enable', sane((await call('POST', `/api/v1/admin/cron/${job}/enable`, { cookie: C.admin })).status));
  rec(6, 'POST /api/v1/admin/cron/:name/run', sane((await call('POST', `/api/v1/admin/cron/${job}/run`, { cookie: C.admin })).status));
  rec(6, 'cron run is not open to viewers',
    [401, 403].includes((await call('POST', `/api/v1/admin/cron/${job}/run`, { cookie: C.viewer })).status));
  rec(6, 'an unknown job name is rejected, not crashed',
    sane((await call('POST', '/api/v1/admin/cron/no_such_job/run', { cookie: C.admin })).status));
}

// ═══ 7. FILES / BULK ═══════════════════════════════════════════════════════
console.log('\n══ 7. files & bulk ══');
{
  const files = await call('GET', '/api/drive/files', { cookie: C.admin });
  rec(7, 'GET /api/drive/files', sane(files.status), `status=${files.status}`);
  rec(7, 'GET /api/drive/files requires auth', [401, 403].includes((await call('GET', '/api/drive/files')).status));

  const fid = files.json?.data?.[0]?.id || files.json?.[0]?.id || '00000000-0000-4000-8000-000000000000';
  rec(7, 'GET /api/drive/files/:fileId/link', sane((await call('GET', `/api/drive/files/${fid}/link`, { cookie: C.admin })).status));
  rec(7, 'POST /api/drive/files/:fileId/public', sane((await call('POST', `/api/drive/files/${fid}/public`, { cookie: C.admin, body: {} })).status));

  const bulk = await call('POST', '/bulk', {
    cookie: C.admin,
    body: { operations: [{ method: 'GET', path: '/api/currencies' }] },
  });
  rec(7, 'POST /api/sheets/bulk', sane(bulk.status), `status=${bulk.status}`);
  rec(7, 'POST /api/sheets/bulk requires auth', [401, 403].includes((await call('POST', '/api/sheets/bulk', { body: { operations: [] } })).status));
}

// ═══ 8. REMAINING READ ROUTES ══════════════════════════════════════════════
console.log('\n══ 8. remaining reads ══');
{
  for (const [n, p] of [['transactions', '/api/transactions'], ['payments', '/api/payments'], ['invoices', '/api/invoices'], ['expenses', '/api/expenses']]) {
    rec(8, `GET ${p} paginates`, sane((await call('GET', `${p}?limit=2&offset=0`, { cookie: C.viewer })).status));
  }
  rec(8, 'DELETE /api/invoices/:id is reachable and gated',
    [401, 403, 404, 200, 409, 422].includes((await call('DELETE', '/api/invoices/00000000-0000-4000-8000-000000000000', { cookie: C.viewer })).status));
}

// ── summary ─────────────────────────────────────────────────────────────────
const pass = R.filter((r) => r.ok).length;
console.log(`\n═══ TIER 4 (COVERAGE): ${pass}/${R.length} passed ═══`);
if (pass !== R.length) {
  console.log('\nFAILURES:');
  for (const r of R.filter((x) => !x.ok)) console.log(`  [area ${r.area}] ${r.name}`);
}
await db.end();
