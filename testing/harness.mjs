import pg from 'pg';
import fs from 'fs';

// ── API coverage ────────────────────────────────────────────────────────────
// Every request any suite makes is recorded, so we can report WHICH of the
// backend's routes were exercised — not just how many assertions passed. A suite
// can pass 200 assertions against six endpoints; this is what makes that visible.
// Flushed to .coverage/<tier>.json on exit; `node coverage.mjs` merges them.
const _hits = [];
let _coverageArmed = false;

export function trackCoverage(tier) {
  if (_coverageArmed) return;
  _coverageArmed = true;
  const flush = () => {
    try {
      fs.mkdirSync('.coverage', { recursive: true });
      fs.writeFileSync(`.coverage/${tier}.json`,
        JSON.stringify({ tier, at: new Date().toISOString(), hits: _hits }));
    } catch (_) {}
  };
  process.on('exit', flush);
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => { flush(); process.exit(1); });
  }
  process.on('uncaughtException', (e) => { flush(); console.error(e); process.exit(1); });
}

// For suites that define their own fetch wrapper: call note() inside it.
export function note(method, path) {
  _hits.push({ method: String(method).toUpperCase(), path: String(path).split('?')[0] });
}

export function makeClient(cfg) {
  const jar = (res) => (res.headers.getSetCookie ? res.headers.getSetCookie() : [])
    .map((c) => c.split(';')[0]).join('; ');

  async function call(method, path, { cookie, body, headers, raw } = {}) {
    _hits.push({ method: String(method).toUpperCase(), path: String(path).split('?')[0] });
    const res = await fetch(cfg.base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(headers || {}) },
      body: raw !== undefined ? raw : (body ? JSON.stringify(body) : undefined),
    });
    let text = '';
    try { text = await res.text(); } catch (_) {}
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    return { status: res.status, json, text, cookie: jar(res), headers: res.headers };
  }

  return { call, jar };
}

export function recorder() {
  const results = [];
  function rec(name, expected, actual, note = '') {
    const pass = expected === actual;
    results.push({ name, expected, actual, pass, note });
    console.log(`${pass ? 'PASS' : '\x1b[31mFAIL\x1b[0m'}  [${expected}|${actual}]  ${name}${note ? '  — ' + note : ''}`);
    return pass;
  }
  function summary(label) {
    const pass = results.filter((r) => r.pass).length;
    console.log(`\n═══ ${label}: ${pass}/${results.length} passed ═══`);
    if (pass !== results.length) {
      console.log('\nFAILURES:');
      for (const r of results.filter((x) => !x.pass)) {
        console.log(`  ${r.name}  expected ${r.expected}, got ${r.actual} ${r.note}`);
      }
    }
    return { pass, total: results.length };
  }
  return { rec, summary, results };
}

export async function connect(cfg) {
  // Seeding and verification are FIXTURES, not app behaviour: they insert rows with no
  // tenant context bound. Once DATABASE_URL points at a NOBYPASSRLS role (SEC-1), the
  // users WITH CHECK policy correctly rejects those inserts. Fixtures therefore use the
  // privileged URL — the same one migrations use — and fall back when it is not split out.
  const url = process.env[cfg.dbUrlVar || 'MIGRATION_DATABASE_URL'] || process.env.DATABASE_URL;
  if (!url) { console.error(`FATAL: no ${cfg.dbUrlVar || 'MIGRATION_DATABASE_URL'} or DATABASE_URL`); process.exit(1); }
  const db = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
  await db.connect();
  return db;
}

// TRAP T1 — a stale server on the port answers with the OLD build and voids the run.
export async function assertFreshServer(cfg, maxUptimeSec = 180) {
  const { call } = makeClient(cfg);
  let res;
  try { res = await call('GET', cfg.healthPath || '/health'); } catch (e) {
    console.error(`FATAL: nothing answering on ${cfg.base} — ${e.message}`);
    process.exit(1);
  }
  if (res.status !== 200) { console.error(`FATAL: health returned ${res.status}`); process.exit(1); }
  const j = res.json || {};
  const uptime = j.uptime ?? j.uptimeSeconds ?? j.data?.uptime ?? null;
  if (uptime === null) {
    console.log('⚠️  health exposes no uptime — cannot auto-detect a stale server (T1). Verify by hand.');
    return;
  }
  if (uptime > maxUptimeSec) {
    console.error(`FATAL: server uptime ${Math.round(uptime)}s > ${maxUptimeSec}s — this is probably a STALE server`);
    console.error('       Kill every node process on the port and boot exactly one, then re-run.');
    process.exit(1);
  }
  console.log(`server fresh (uptime ${Math.round(uptime)}s)\n`);
}

// Most generated backends mint a new tenant per signup and expose no member-creation
// endpoint, so non-owner roles are unreachable through the API. Seed them directly,
// then log each in so the cookies are real. The gap is itself a finding (BUG-2).
export async function seedTenant(cfg, db, hashPassword, stamp = Date.now()) {
  const { call } = makeClient(cfg);
  const A = cfg.authPrefix ?? '/auth';
  const pw = cfg.password || 'TestPass1!';

  const ownerEmail = `owner${stamp}@t.io`;
  const su = await call('POST', `${A}/signup`, {
    body: { email: ownerEmail, password: pw, first_name: 'O', last_name: 'W', ...(cfg.signupExtra || {}) },
  });
  if (su.status !== 201) { console.error('signup failed', su.status, JSON.stringify(su.json)); process.exit(1); }

  const user = su.json.user || su.json.data?.user || su.json;
  const tenant = user.tenant_id;
  const ownerRole = cfg.signupRole || user.role;

  const hash = await hashPassword(pw);
  const users = { [ownerRole]: { email: ownerEmail, cookie: su.cookie } };

  for (const role of cfg.roles.filter((r) => r !== ownerRole)) {
    const email = `${role}${stamp}@t.io`;
    await db.query(
      'INSERT INTO users (email, password_hash, tenant_id, role, first_name, last_name) VALUES ($1,$2,$3,$4,$5,$6)',
      [email, hash, tenant, role, role, 'U']
    );
    const li = await call('POST', `${A}/login`, { body: { email, password: pw } });
    if (li.status !== 200) {
      console.error(`login failed for ${role}`, li.status, JSON.stringify(li.json));
      console.error('  ↳ is this role in the spec AND the users.role CHECK constraint?');
      process.exit(1);
    }
    users[role] = { email, cookie: li.cookie };
  }

  console.log(`tenant = ${tenant}\nroles  = ${Object.keys(users).join(', ')}\n`);
  return { tenant, users, ownerRole, stamp, pw, cookieOf: (r) => users[r].cookie };
}

// A second, independent tenant — the basis of every isolation and RLS assertion.
export async function seedSecondTenant(cfg, stamp = Date.now()) {
  const { call } = makeClient(cfg);
  const A = cfg.authPrefix ?? '/auth';
  const email = `other${stamp}@t.io`;
  const su = await call('POST', `${A}/signup`, {
    body: { email, password: cfg.password || 'TestPass1!', first_name: 'X', last_name: 'Y', ...(cfg.signupExtra || {}) },
  });
  if (su.status !== 201) { console.error('second-tenant signup failed', su.status, JSON.stringify(su.json)); process.exit(1); }
  const user = su.json.user || su.json.data?.user || su.json;
  return { email, cookie: su.cookie, tenant: user.tenant_id };
}

export const listOf = (json) =>
  (json && (json.data || json.items || json.results || (Array.isArray(json) ? json : null))) || [];

export const idOf = (json) => json && (json.id || json.data?.id);
