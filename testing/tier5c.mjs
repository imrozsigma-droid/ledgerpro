import 'dotenv/config';
import pg from 'pg';
import { trackCoverage, note } from './harness.mjs';
trackCoverage('tier5c');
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
  const r = await fetch(B + p, { method: m, headers: h, body: o.raw !== undefined ? o.raw : (o.body ? JSON.stringify(o.body) : undefined) });
  let txt = ''; try { txt = await r.text(); } catch (_) {}
  let j = null; try { j = JSON.parse(txt); } catch (_) {}
  return { status: r.status, json: j, text: txt, headers: r.headers, cookie: jar(r) };
}
async function tenant(tag) {
  const su = await call('POST', '/auth/signup', { body: { email: `${tag}${s}@t.io`, password: PW } });
  const t = su.json.user.tenant_id, h = await hashPassword(PW);
  const C = { owner: su.cookie };
  for (const role of ['admin', 'accountant', 'viewer']) {
    await db.query('INSERT INTO users (email,password_hash,tenant_id,role) VALUES ($1,$2,$3,$4)', [`${tag}${role}${s}@t.io`, h, t, role]);
    C[role] = (await call('POST', '/auth/login', { body: { email: `${tag}${role}${s}@t.io`, password: PW } })).cookie;
  }
  return { t, C, uid: su.json.user.id };
}
const A = await tenant('ca'), T2 = await tenant('cb');
console.log(`\ntenantA=${A.t}\ntenantB=${T2.t}\n`);

// ═══ 1. SECURITY HEADERS + CORS ═══════════════════════════════════════════
console.log('══ 1. headers & CORS ══');
const hres = await call('GET', '/health');
const H = n => hres.headers.get(n);
rec(1, 'X-Content-Type-Options: nosniff', H('x-content-type-options') === 'nosniff', `${H('x-content-type-options')}`);
rec(1, 'X-Frame-Options / frame-ancestors set', !!(H('x-frame-options') || (H('content-security-policy') || '').includes('frame-ancestors')), `${H('x-frame-options')}`);
rec(1, 'Content-Security-Policy present', !!H('content-security-policy'), `${(H('content-security-policy') || 'absent').slice(0, 60)}`);
rec(1, 'Strict-Transport-Security present', !!H('strict-transport-security'), `${H('strict-transport-security') || 'absent'}`);
const evil = await call('GET', '/health', { headers: { Origin: 'https://evil.example' } });
const acao = evil.headers.get('access-control-allow-origin');
rec(1, 'CORS does not reflect an arbitrary Origin', acao !== 'https://evil.example', `ACAO=${acao || 'absent'}`);
rec(1, 'CORS does not combine wildcard with credentials', !(acao === '*' && evil.headers.get('access-control-allow-credentials') === 'true'), `ACAO=${acao} creds=${evil.headers.get('access-control-allow-credentials')}`);

// ═══ 2. XSS / sanitizeInput ═══════════════════════════════════════════════
console.log('\n══ 2. XSS / input sanitisation ══');
const xss = '<script>alert(1)</script>';
const c1 = await call('POST', '/api/customers', { cookie: A.C.accountant, body: { name: xss, email: `x1${s}@c.io` } });
const stored1 = c1.status === 201 ? (await db.query('SELECT name FROM customers WHERE id=$1', [c1.json.id])).rows[0].name : null;
rec(2, 'script tag neutralised or rejected', c1.status !== 201 || !/<script>/i.test(stored1 || ''), `status=${c1.status} stored=${JSON.stringify(stored1)}`);
const img = '<img src=x onerror=alert(1)>';
const c2 = await call('POST', '/api/customers', { cookie: A.C.accountant, body: { name: img, email: `x2${s}@c.io` } });
const stored2 = c2.status === 201 ? (await db.query('SELECT name FROM customers WHERE id=$1', [c2.json.id])).rows[0].name : null;
rec(2, 'img/onerror payload neutralised or rejected', c2.status !== 201 || !/onerror/i.test(stored2 || ''), `stored=${JSON.stringify(stored2)}`);
const c3 = await call('POST', '/api/customers', { cookie: A.C.accountant, body: { name: 'Smith & Co — "Ltd"', email: `x3${s}@c.io` } });
const stored3 = c3.status === 201 ? (await db.query('SELECT name FROM customers WHERE id=$1', [c3.json.id])).rows[0].name : null;
rec(2, 'legitimate punctuation survives sanitisation', c3.status === 201 && (stored3 || '').includes('&'), `stored=${JSON.stringify(stored3)}`);
rec(2, 'responses are JSON content-type (not sniffable HTML)', (c3.headers.get('content-type') || '').includes('application/json'), `${c3.headers.get('content-type')}`);

// ═══ 3. AUDIT LOG INTEGRITY ═══════════════════════════════════════════════
console.log('\n══ 3. audit log integrity ══');
const before = (await db.query('SELECT COUNT(*)::int c FROM audit_logs WHERE tenant_id=$1', [A.t])).rows[0].c;
await call('POST', '/api/accounts', { cookie: A.C.admin, body: { name: 'Aud' + s, account_type: 'asset', currency: 'USD' } });
const after = (await db.query('SELECT COUNT(*)::int c FROM audit_logs WHERE tenant_id=$1', [A.t])).rows[0].c;
rec(3, 'a write produces an audit row', after > before, `${before} -> ${after}`);
const denied = await call('POST', '/api/accounts', { cookie: A.C.viewer, body: { name: 'Nope', account_type: 'asset', currency: 'USD' } });
const afterDenied = (await db.query('SELECT COUNT(*)::int c FROM audit_logs WHERE tenant_id=$1', [A.t])).rows[0].c;
rec(3, 'a DENIED (403) attempt is also audited', afterDenied > after, `403=${denied.status}, rows ${after} -> ${afterDenied}`);
for (const [m, p] of [['POST', '/api/v1/audit'], ['DELETE', '/api/v1/audit'], ['PUT', '/api/v1/audit']]) {
  const r = await call(m, p, { cookie: A.C.admin, body: { x: 1 } });
  rec(3, `${m} /api/v1/audit is not writable`, r.status === 404 || r.status === 405 || r.status === 403, `status=${r.status}`);
}
const xt = await call('GET', '/api/v1/audit', { cookie: T2.C.admin });
const leaked = xt.status === 200 && JSON.stringify(xt.json || {}).includes(A.t);
rec(3, "tenant B's audit list contains no tenant A ids", !leaked, `status=${xt.status}`);

// ═══ 4. CRON / ADMIN ENDPOINTS ════════════════════════════════════════════
console.log('\n══ 4. cron / admin endpoints ══');
for (const role of ['viewer', 'accountant']) {
  rec(4, `GET /api/v1/admin/cron denied to ${role}`, (await call('GET', '/api/v1/admin/cron', { cookie: A.C[role] })).status === 403, '');
}
rec(4, 'cron run denied to viewer', (await call('POST', '/api/v1/admin/cron/expire:invoice:overdue/run', { cookie: A.C.viewer })).status === 403);
rec(4, 'cron endpoints reject unauthenticated', (await call('GET', '/api/v1/admin/cron')).status === 401);
const trav = await call('POST', '/api/v1/admin/cron/..%2F..%2Fetc%2Fpasswd/run', { cookie: A.C.admin });
rec(4, 'cron :name traversal rejected', trav.status >= 400 && trav.status !== 500, `status=${trav.status}`);
const unknown = await call('POST', '/api/v1/admin/cron/no_such_job_xyz/run', { cookie: A.C.admin });
rec(4, 'unknown cron job → 4xx not 500', unknown.status >= 400 && unknown.status < 500, `status=${unknown.status}`);

// ═══ 5. IDEMPOTENCY KEY ABUSE ═════════════════════════════════════════════
console.log('\n══ 5. idempotency key abuse ══');
const custA = (await db.query('INSERT INTO customers (tenant_id,name,email) VALUES ($1,$2,$3) RETURNING id', [A.t, 'IA', `ia${s}@c.io`])).rows[0].id;
const custB = (await db.query('INSERT INTO customers (tenant_id,name,email) VALUES ($1,$2,$3) RETURNING id', [T2.t, 'IB', `ib${s}@c.io`])).rows[0].id;
const invA = await call('POST', '/api/invoices', { cookie: A.C.accountant, body: { customer_id: custA, amount: 100, currency: 'USD', issue_date: '2026-07-28', due_date: '2026-08-28' } });
await call('PATCH', `/api/invoices/${invA.json.id}/transition`, { cookie: A.C.accountant, body: { action: 'sent' } });
const invB = await call('POST', '/api/invoices', { cookie: T2.C.accountant, body: { customer_id: custB, amount: 100, currency: 'USD', issue_date: '2026-07-28', due_date: '2026-08-28' } });
await call('PATCH', `/api/invoices/${invB.json.id}/transition`, { cookie: T2.C.accountant, body: { action: 'sent' } });
const KEY = 'shared-key-' + s;
const pa = await call('POST', '/api/payments', { cookie: A.C.accountant, headers: { 'Idempotency-Key': KEY }, body: { invoice_id: invA.json.id, amount: 10, currency: 'USD', method: 'card' } });
const pb = await call('POST', '/api/payments', { cookie: T2.C.accountant, headers: { 'Idempotency-Key': KEY }, body: { invoice_id: invB.json.id, amount: 10, currency: 'USD', method: 'card' } });
rec(5, 'same key in tenant B is NOT served tenant A\'s response', !(pb.status === 201 && pb.json && pb.json.id === (pa.json || {}).id), `A=${pa.status}:${(pa.json||{}).id} B=${pb.status}:${(pb.json||{}).id}`);
rec(5, "tenant B's payment belongs to tenant B", pb.status !== 201 || (pb.json && pb.json.tenant_id === T2.t), `tenant=${(pb.json||{}).tenant_id}`);
const replay = await call('POST', '/api/payments', { cookie: A.C.accountant, headers: { 'Idempotency-Key': KEY }, body: { invoice_id: invA.json.id, amount: 10, currency: 'USD', method: 'card' } });
rec(5, 'replayed key returns the stored response, not a second charge', replay.json && pa.json && replay.json.id === pa.json.id, `first=${(pa.json||{}).id} replay=${(replay.json||{}).id}`);
const nRows = (await db.query('SELECT COUNT(*)::int c FROM payments WHERE invoice_id=$1 AND deleted_at IS NULL', [invA.json.id])).rows[0].c;
rec(5, 'replay created no second payment row', nRows === 1, `${nRows} rows`);

// ═══ 6. PATH TRAVERSAL ════════════════════════════════════════════════════
console.log('\n══ 6. path traversal ══');
const expA = await call('POST', '/api/expenses', { cookie: A.C.accountant, body: { title: 'T', description: 'T', category: 'c', vendor: 'v', amount: 10, currency: 'USD', expense_date: '2026-07-28' } });
const eid = expA.json && expA.json.id;
const trav1 = await call('POST', `/api/drive/receipts/..%2F..%2Fetc/${eid}`, { cookie: A.C.admin, body: { filename: 'a.pdf', mimeType: 'application/pdf', contentBase64: 'eA==' } });
rec(6, 'drive :entity traversal rejected', trav1.status >= 400 && trav1.status !== 500, `status=${trav1.status}`);
const trav2 = await call('POST', `/api/drive/receipts/expense/${eid}`, { cookie: A.C.admin, body: { filename: '../../../etc/passwd', mimeType: 'application/pdf', contentBase64: 'eA==' } });
rec(6, 'traversal in filename rejected or neutralised', trav2.status >= 400, `status=${trav2.status} ${JSON.stringify(trav2.json).slice(0, 70)}`);
const trav3 = await call('POST', `/api/drive/receipts/expense/${eid}`, { cookie: A.C.admin, body: { filename: 'a .pdf', mimeType: 'application/pdf', contentBase64: 'eA==' } });
rec(6, 'null byte in filename rejected', trav3.status >= 400, `status=${trav3.status}`);
const trav4 = await call('POST', '/api/drive/receipts/unknown_entity/' + eid, { cookie: A.C.admin, body: { filename: 'a.pdf', mimeType: 'application/pdf', contentBase64: 'eA==' } });
rec(6, 'unknown entity type → 400', trav4.status === 400, `status=${trav4.status}`);

// ═══ 7. JWT EDGE CASES ════════════════════════════════════════════════════
console.log('\n══ 7. JWT edge cases ══');
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const sig = (p, k) => crypto.createHmac('sha256', k).update(p).digest('base64url');
const claims = { userId: A.uid, tenantId: A.t, role: 'admin', email: `ca${s}@t.io`, iat: Math.floor(Date.now() / 1e3), exp: Math.floor(Date.now() / 1e3) + 3600 };
const kid = `${b64({ alg: 'HS256', typ: 'JWT', kid: '../../dev/null' })}.${b64(claims)}`;
rec(7, 'kid injection rejected', (await call('GET', '/api/accounts', { headers: { cookie: `access_token=${kid}.${sig(kid, process.env.JWT_SECRET)}` } })).status === 200 ? false : true, 'kid ignored or rejected');
const esc = { ...claims, role: 'owner' };
const p2 = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(esc)}`;
const escalated = await call('DELETE', `/api/customers/${custA}`, { headers: { cookie: `access_token=${p2}.${sig(p2, 'not-the-secret')}` } });
rec(7, 'role escalation via unsigned tamper rejected', escalated.status === 401, `status=${escalated.status}`);
const delEmail = `gone${s}@t.io`;
const delUser = (await db.query('INSERT INTO users (email,password_hash,tenant_id,role) VALUES ($1,$2,$3,$4) RETURNING id', [delEmail, await hashPassword(PW), A.t, 'admin'])).rows[0].id;
const delCookie = (await call('POST', '/auth/login', { body: { email: delEmail, password: PW } })).cookie;
await db.query('UPDATE users SET deleted_at = NOW() WHERE id=$1', [delUser]);
const afterDelete = await call('GET', '/api/accounts', { cookie: delCookie });
rec(7, 'token of a soft-deleted user is rejected', afterDelete.status === 401, `status=${afterDelete.status} — if 200, deletion does not revoke access`);
const noneAlg = `${b64({ alg: 'none', typ: 'JWT' })}.${b64(esc)}.`;
rec(7, 'alg:none with elevated role rejected', (await call('GET', '/api/accounts', { headers: { cookie: `access_token=${noneAlg}` } })).status === 401);

const pass = R.filter(r => r.ok).length;
console.log(`\n═══ TIER 5c: ${pass}/${R.length} passed ═══`);
const f = R.filter(r => !r.ok);
if (f.length) { console.log('\nFAILURES:'); for (const x of f) console.log(`  [cat ${x.cat}] ${x.name} — ${x.note}`); }
await db.end();
