import 'dotenv/config';
import pg from 'pg';
import { trackCoverage, note } from './harness.mjs';
trackCoverage('tier5b');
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

const su = await call('POST', '/auth/signup', { body: { email: `b${s}@t.io`, password: PW } });
const t = su.json.user.tenant_id, h = await hashPassword(PW);
await db.query('INSERT INTO users (email,password_hash,tenant_id,role) VALUES ($1,$2,$3,$4)', [`badm${s}@t.io`, h, t, 'admin']);
await db.query('INSERT INTO users (email,password_hash,tenant_id,role) VALUES ($1,$2,$3,$4)', [`bvw${s}@t.io`, h, t, 'viewer']);
const CA = (await call('POST', '/auth/login', { body: { email: `badm${s}@t.io`, password: PW } })).cookie;
const CV = (await call('POST', '/auth/login', { body: { email: `bvw${s}@t.io`, password: PW } })).cookie;
console.log(`\nNODE_ENV=${process.env.NODE_ENV || '(unset)'}  tenant=${t}\n`);

// ═══ 1. INFORMATION DISCLOSURE ════════════════════════════════════════════
console.log('══ 1. information disclosure ══');
const leaky = /column .* does not exist|relation .*does not exist|syntax error at or near|pg_|node_modules|at Object\.|\.js:\d+:\d+|SELECT .* FROM|INSERT INTO/i;

const e1 = await call('GET', '/api/accounts?limit=notanumber', { cookie: CA });
rec(1, 'bad query param leaks no SQL/stack', !leaky.test(e1.text), `${e1.status} ${e1.text.slice(0, 80)}`);
const e2 = await call('POST', '/api/accounts', { cookie: CA, raw: '{"name":' , headers: { 'content-type': 'application/json' } });
rec(1, 'malformed JSON leaks no parser internals', !leaky.test(e2.text) && !/JSON\.parse|SyntaxError/i.test(e2.text), `${e2.status} ${e2.text.slice(0, 80)}`);
const e3 = await call('GET', '/api/accounts/not-a-uuid', { cookie: CA });
rec(1, 'bad UUID leaks no driver detail', !leaky.test(e3.text), `${e3.status} ${e3.text.slice(0, 70)}`);
rec(1, 'X-Powered-By header removed', !e1.headers.get('x-powered-by'), `x-powered-by=${e1.headers.get('x-powered-by') || 'absent'}`);
const nf = await call('GET', '/api/definitely-not-a-route', { cookie: CA });
rec(1, '404 does not enumerate routes', !/\/api\/(accounts|invoices|payments).*\/api\//s.test(nf.text), `${nf.status} ${nf.text.slice(0, 70)}`);
rec(1, 'no stack trace in any error body', ![e1, e2, e3, nf].some(r => /\n\s+at /.test(r.text)), '');

// ═══ 2. USER ENUMERATION ══════════════════════════════════════════════════
console.log('\n══ 2. user enumeration ══');
const dup = await call('POST', '/auth/signup', { body: { email: `badm${s}@t.io`, password: PW } });
rec(2, 'signup does not confirm an email is registered', dup.status !== 409, `${dup.status} ${JSON.stringify(dup.json).slice(0, 70)}`);
const realBad = await call('POST', '/auth/login', { body: { email: `badm${s}@t.io`, password: 'WrongPass1!' } });
const fakeBad = await call('POST', '/auth/login', { body: { email: `nosuch${s}@t.io`, password: 'WrongPass1!' } });
rec(2, 'login response identical for real vs unknown user',
  realBad.status === fakeBad.status && JSON.stringify(realBad.json) === JSON.stringify(fakeBad.json),
  `real=${realBad.status}:${JSON.stringify(realBad.json).slice(0, 55)}  fake=${fakeBad.status}:${JSON.stringify(fakeBad.json).slice(0, 55)}`);
rec(2, 'no attemptsRemaining counter leaked for unknown user',
  !(fakeBad.json && 'attemptsRemaining' in fakeBad.json), `${JSON.stringify(fakeBad.json).slice(0, 70)}`);
const tm = async (email) => { const a = Date.now(); await call('POST', '/auth/login', { body: { email, password: 'WrongPass1!' } }); return Date.now() - a; };
// A hosted Postgres adds seconds of variable latency, so two samples measure the network, not
// the app. Take the MEDIAN of several and compare against observed jitter rather than a fixed
// millisecond budget — an oracle shows up as a consistent gap, not a single slow request.
const med = async (email, n = 5) => { const v = []; for (let i = 0; i < n; i++) v.push(await tm(email)); v.sort((a, b) => a - b); return v[Math.floor(n / 2)]; };
const tReal = await med(`badm${s}@t.io`);
const tFake = await med(`nosuch${s}@t.io`);
const jitter = Math.max(400, tReal * 0.5);
rec(2, 'no timing oracle (median gap within network jitter)', Math.abs(tReal - tFake) < jitter, `real=${tReal.toFixed(0)}ms fake=${tFake.toFixed(0)}ms tolerance=${jitter.toFixed(0)}ms`);

// ═══ 3. DoS / RESOURCE EXHAUSTION ═════════════════════════════════════════
console.log('\n══ 3. DoS / resource exhaustion ══');
const big = await call('GET', '/api/accounts?limit=999999', { cookie: CA });
const nRows = big.json && (big.json.data || []).length;
rec(3, 'limit=999999 is capped', big.status === 400 || (nRows !== undefined && nRows <= 200), `status=${big.status} rows=${nRows} limitEcho=${big.json && big.json.limit}`);
const neg = await call('GET', '/api/accounts?limit=-1', { cookie: CA });
rec(3, 'limit=-1 rejected or normalised', neg.status === 400 || (neg.json && Number(neg.json.limit) >= 0), `status=${neg.status} limit=${neg.json && neg.json.limit}`);
const off = await call('GET', '/api/accounts?offset=999999999999', { cookie: CA });
rec(3, 'absurd offset handled', off.status === 200 || off.status === 400, `status=${off.status}`);
const D = 5000; const deepRaw = '{"a":'.repeat(D) + '1' + '}'.repeat(D);
const deep = await call('POST', '/api/accounts', { cookie: CA, raw: deepRaw });
rec(3, 'deeply nested JSON (5k) does not 500', deep.status !== 500 && deep.status !== 0, `status=${deep.status}`);
const huge = await call('POST', '/api/accounts', { cookie: CA, raw: JSON.stringify({ name: 'x'.repeat(12 * 1024 * 1024), account_type: 'asset', currency: 'USD' }) });
rec(3, '12MB body rejected (413/400), not accepted', huge.status === 413 || huge.status === 400, `status=${huge.status}`);
const arr = await call('POST', '/api/sheets/bulk', { cookie: CA, body: { sheetName: 'transactions', rows: Array.from({ length: 20000 }, () => ['a', 'b', 'c']) } });
rec(3, '20k-row bulk write rejected', arr.status === 413 || arr.status === 400, `status=${arr.status} ${JSON.stringify(arr.json).slice(0, 60)}`);
rec(3, 'server still alive after DoS probes', (await call('GET', '/health')).status === 200, '');

// ═══ 4. RATE LIMITING (run last — exhausts the limiter) ═══════════════════
console.log('\n══ 4. rate limiting ══');
const burst = [];
const BURST = Math.max(26, (parseInt(process.env.AUTH_IP_LOCKOUT_MAX || '20') || 20) + 6);
for (let i = 0; i < BURST; i++) burst.push((await call('POST', '/auth/login', { body: { email: `badm${s}@t.io`, password: 'WrongPass1!' } })).status);
const got429 = burst.filter(c => c === 429).length;
rec(4, 'brute-force login is rate limited', got429 > 0, `${got429}/${BURST} got 429, first 429 at attempt ${burst.indexOf(429) + 1 || 'never'}`);
const alt = await call('POST', '/auth/login/', { body: { email: `badm${s}@t.io`, password: 'WrongPass1!' } });
rec(4, 'trailing-slash path does not bypass the limiter', alt.status === 429 || alt.status === 404, `status=${alt.status}`);
const upper = await call('POST', '/AUTH/login', { body: { email: `badm${s}@t.io`, password: 'WrongPass1!' } });
rec(4, 'case-variant path does not bypass the limiter', upper.status === 429 || upper.status === 404, `status=${upper.status}`);
const otherAcct = await call('POST', '/auth/login', { body: { email: `bvw${s}@t.io`, password: 'WrongPass1!' } });
rec(4, 'limiter is per-IP not per-account (blocks other accounts too)', otherAcct.status === 429, `status=${otherAcct.status} — if 401, limiter is per-account and an attacker can rotate emails`);
const apiStill = await call('GET', '/api/accounts', { cookie: CA });
rec(4, 'auth limiter does not lock out the whole API', apiStill.status === 200, `status=${apiStill.status}`);

const pass = R.filter(r => r.ok).length;
console.log(`\n═══ TIER 5b: ${pass}/${R.length} passed ═══`);
const f = R.filter(r => !r.ok);
if (f.length) { console.log('\nFAILURES:'); for (const x of f) console.log(`  [cat ${x.cat}] ${x.name} — ${x.note}`); }
await db.end();
