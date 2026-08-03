import 'dotenv/config';
import pg from 'pg';
import { trackCoverage, note } from './harness.mjs';
trackCoverage('tier3');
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
if (su.status !== 201) { console.error('signup failed', su.status, su.json); process.exit(1); }
const tenant = su.json.user.tenant_id;
const hash = await hashPassword(PW);
const C = { owner: su.cookie };
for (const role of ['admin', 'viewer']) {
  const email = `${role}${stamp}@t.io`;
  await db.query('INSERT INTO users (email,password_hash,tenant_id,role) VALUES ($1,$2,$3,$4)', [email, hash, tenant, role]);
  const li = await call('POST', '/auth/login', { body: { email, password: PW } });
  if (li.status !== 200) { console.error('login failed', role, li.status, li.json); process.exit(1); }
  C[role] = li.cookie;
}
console.log(`\ntenant=${tenant}  roles ready\n`);

// ── FX ────────────────────────────────────────────────────────────────────
console.log('── fx / multi-currency ──');

const cur = await call('GET', '/api/currencies', { cookie: C.viewer });
rec('GET /api/currencies (viewer)', 200, cur.status);
recTrue('currencies list is seeded', !!(cur.json && cur.json.currencies && cur.json.currencies.length > 0),
  `${(cur.json && cur.json.currencies || []).length} currencies`);
rec('GET /api/currencies (no auth) denied', 401, (await call('GET', '/api/currencies')).status);

// admin-only rate management
const ar = await call('POST', '/api/admin/fx/rates', { cookie: C.admin, body: { base: 'USD', quote: 'EUR', rate: '0.92', source: 'test' } });
rec('POST /api/admin/fx/rates (admin)', 201, ar.status, ar.status >= 400 ? JSON.stringify(ar.json).slice(0, 110) : '');
rec('POST /api/admin/fx/rates (viewer) denied', 403, (await call('POST', '/api/admin/fx/rates', { cookie: C.viewer, body: { base: 'USD', quote: 'EUR', rate: '1' } })).status);
rec('POST /api/admin/fx/rates (owner) denied', 403, (await call('POST', '/api/admin/fx/rates', { cookie: C.owner, body: { base: 'USD', quote: 'EUR', rate: '1' } })).status);

// validation
rec('rate base==quote rejected', 400, (await call('POST', '/api/admin/fx/rates', { cookie: C.admin, body: { base: 'USD', quote: 'USD', rate: '1' } })).status);
rec('rate <= 0 rejected', 400, (await call('POST', '/api/admin/fx/rates', { cookie: C.admin, body: { base: 'USD', quote: 'GBP', rate: '0' } })).status);
rec('unknown currency rejected', 400, (await call('POST', '/api/admin/fx/rates', { cookie: C.admin, body: { base: 'USD', quote: 'ZZZ', rate: '1' } })).status);

const lr = await call('GET', '/api/admin/fx/rates?base=USD&quote=EUR', { cookie: C.admin });
rec('GET /api/admin/fx/rates (admin)', 200, lr.status);
recTrue('listed rate we just added', !!(lr.json && lr.json.count > 0), `count=${lr.json && lr.json.count}`);
rec('GET /api/admin/fx/rates (viewer) denied', 403, (await call('GET', '/api/admin/fx/rates', { cookie: C.viewer })).status);

const q = await call('GET', '/api/fx/quote?from=USD&to=EUR&amount=100', { cookie: C.viewer });
rec('GET /api/fx/quote (viewer)', 200, q.status, q.status >= 400 ? JSON.stringify(q.json).slice(0, 110) : '');
recTrue('quote returns a converted amount', !!(q.json && (q.json.result || q.json.amount || q.json.converted)),
  JSON.stringify(q.json || {}).slice(0, 90));
rec('quote with no rate on pair → 422', 422, (await call('GET', '/api/fx/quote?from=GBP&to=JPY&amount=10', { cookie: C.viewer })).status);
rec('quote with unknown currency → 400', 400, (await call('GET', '/api/fx/quote?from=USD&to=ZZZ&amount=10', { cookie: C.viewer })).status);

const cv = await call('POST', '/api/fx/convert', { cookie: C.viewer, body: { from: 'USD', to: 'EUR', amount: 100, reference: 'T3' } });
rec('POST /api/fx/convert (viewer)', 201, cv.status, cv.status >= 400 ? JSON.stringify(cv.json).slice(0, 110) : '');
const conv = await db.query('SELECT COUNT(*)::int c FROM fx_conversions WHERE tenant_id=$1', [tenant]);
recTrue('conversion persisted to fx_conversions', conv.rows[0].c > 0, `${conv.rows[0].c} rows`);

// ── APPROVALS ─────────────────────────────────────────────────────────────
console.log('\n── approvals ──');

const entId = (await db.query('SELECT gen_random_uuid() id')).rows[0].id;
const sub = await call('POST', '/api/approvals', { cookie: C.viewer, body: { entity_type: 'expense', entity_id: entId, note: 'please review' } });
rec('POST /api/approvals (any authed user)', 201, sub.status, sub.status >= 400 ? JSON.stringify(sub.json).slice(0, 110) : '');
const apprId = sub.json && sub.json.data && sub.json.data.id;

rec('duplicate pending submission → 409', 409, (await call('POST', '/api/approvals', { cookie: C.viewer, body: { entity_type: 'expense', entity_id: entId } })).status);

const pend = await call('GET', '/api/approvals/pending', { cookie: C.admin });
rec('GET /api/approvals/pending (admin)', 200, pend.status);
recTrue('pending list contains our request', !!(pend.json && pend.json.data && pend.json.data.length > 0),
  `${(pend.json && pend.json.data || []).length} pending`);
rec('GET /api/approvals/pending (viewer) denied', 403, (await call('GET', '/api/approvals/pending', { cookie: C.viewer })).status);

const st = await call('GET', `/api/approvals/status/expense/${entId}`, { cookie: C.viewer });
rec('GET /api/approvals/status/:type/:id (viewer)', 200, st.status);

rec('PATCH /:id/approve (viewer) denied', 403, (await call('PATCH', `/api/approvals/${apprId}/approve`, { cookie: C.viewer, body: { comment: 'no' } })).status);
const ap = await call('PATCH', `/api/approvals/${apprId}/approve`, { cookie: C.admin, body: { comment: 'ok' } });
rec('PATCH /:id/approve (admin)', 200, ap.status, ap.status >= 400 ? JSON.stringify(ap.json).slice(0, 110) : '');

const ent2 = (await db.query('SELECT gen_random_uuid() id')).rows[0].id;
const sub2 = await call('POST', '/api/approvals', { cookie: C.viewer, body: { entity_type: 'invoice', entity_id: ent2 } });
const rj = await call('PATCH', `/api/approvals/${sub2.json && sub2.json.data && sub2.json.data.id}/reject`, { cookie: C.admin, body: { comment: 'nope' } });
rec('PATCH /:id/reject (admin)', 200, rj.status, rj.status >= 400 ? JSON.stringify(rj.json).slice(0, 110) : '');

// cross-tenant isolation
const o2 = await call('POST', '/auth/signup', { body: { email: `x${stamp}@t.io`, password: PW } });
const iso = await call('GET', `/api/approvals/status/expense/${entId}`, { cookie: o2.cookie });
recTrue('cross-tenant approval status is empty/404', iso.status === 404 || !(iso.json && iso.json.data && iso.json.data.id),
  `status=${iso.status}`);

// ── summary ───────────────────────────────────────────────────────────────
const pass = R.filter((r) => r.pass).length;
console.log(`\n═══ TIER 3: ${pass}/${R.length} passed ═══`);
const fails = R.filter((r) => !r.pass);
if (fails.length) { console.log('\nFAILURES:'); for (const f of fails) console.log(`  ${f.name}  [want ${f.expected}, got ${f.actual}] ${f.note}`); }
await db.end();
