#!/usr/bin/env node
// ONE COMMAND. Boots the backend, runs every tier in order, reports.
//
//   node run.mjs                 all tiers
//   node run.mjs tier2 tier5     only these
//   node run.mjs --no-server     a server is already running; do not manage one
//
// Why this exists rather than `node --test`: these are live integration suites, not unit
// tests. They need a real server and a real Postgres, the server must be RESTARTED between
// tiers (the auth rate limiter is in-memory, so the next suite would die at signup), and a
// hosted Postgres will occasionally drop a connection under back-to-back load — which is an
// infrastructure blip, not a failure, so a tier that dies that way is retried once.
import { spawn } from 'child_process';
import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'fs';
import path from 'path';

// The suites live in testing/ but must RUN from the backend root: dotenv reads .env from the
// working directory, and the app's own modules resolve from there. ESM relative imports
// resolve against each file's own URL, so ./harness.mjs still finds its neighbour.
const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..');
if (existsSync(path.join(ROOT, 'src', 'server.js'))) process.chdir(ROOT);
const T = (t) => path.join('testing', t + '.mjs');

const ALL = ['tier1', 'tier2', 'tier3', 'tier4', 'tier5', 'tier5b', 'tier5c'];
const args = process.argv.slice(2);
const manageServer = !args.includes('--no-server');
const picked = args.filter((a) => !a.startsWith('--'));
const tiers = (picked.length ? picked : ALL).filter((t) => existsSync(T(t)));

const BASE = process.env.TEST_BASE || 'http://localhost:3000';
const LOGS = path.join('testing', '.testlogs');
mkdirSync(LOGS, { recursive: true });

const c = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  b: (s) => `\x1b[1m${s}\x1b[0m`,
  g: (s) => `\x1b[32m${s}\x1b[0m`,
  r: (s) => `\x1b[31m${s}\x1b[0m`,
  y: (s) => `\x1b[33m${s}\x1b[0m`,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (tiers.length === 0) {
  console.error('No tier files found. Run this from the backend root with the suites copied in.');
  process.exit(1);
}
if (!process.env.DATABASE_URL && !existsSync('.env')) {
  console.error('No .env and no DATABASE_URL. This suite needs a real Postgres.');
  process.exit(1);
}

// ── server lifecycle ────────────────────────────────────────────────────────
let server = null;

async function health() {
  try {
    const r = await fetch(BASE + '/health', { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return null;
    return await r.json().catch(() => ({}));
  } catch { return null; }
}

async function startServer(tag) {
  if (!manageServer) return;
  await stopServer();
  const out = path.join(LOGS, `server-${tag}.log`);
  const fd = (await import('fs')).openSync(out, 'w');
  server = spawn(process.execPath, ['src/server.js'], { stdio: ['ignore', fd, fd], detached: false });

  // wait for a FRESH server: /health must answer AND report a small uptime, so we can never
  // silently test against a stale process someone left on the port.
  for (let i = 0; i < 40; i++) {
    await sleep(1000);
    const h = await health();
    if (h) {
      const up = h.uptime ?? h.uptimeSeconds ?? 0;
      if (up > 120) {
        console.error(c.r(`  a server with ${Math.round(up)}s uptime is on the port — kill it and re-run`));
        process.exit(1);
      }
      return true;
    }
  }
  console.error(c.r(`  server did not become healthy — see ${out}`));
  return false;
}

// child.kill() does NOT reliably kill a spawned node process on Windows. When it fails the old
// server keeps the port, the next spawn cannot bind, and every following tier silently talks to
// a stale server with a tripped rate limiter — which looks like a cascade of auth failures. Kill
// whatever actually holds the port, then confirm it is free before returning.
async function stopServer() {
  if (server) { try { server.kill('SIGKILL'); } catch {} server = null; }
  const port = new URL(BASE).port || '3000';
  for (let i = 0; i < 8; i++) {
    if (process.platform === 'win32') {
      await new Promise((res) => {
        const ps = spawn('powershell.exe', ['-NoProfile', '-Command',
          `Get-NetTCPConnection -LocalPort ${port} -State Listen -EA SilentlyContinue | ` +
          `ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -EA SilentlyContinue }`],
          { stdio: 'ignore' });
        ps.on('close', res); ps.on('error', res);
      });
    } else {
      await new Promise((res) => {
        const k = spawn('sh', ['-c', `lsof -ti tcp:${port} | xargs -r kill -9`], { stdio: 'ignore' });
        k.on('close', res); k.on('error', res);
      });
    }
    await sleep(1500);
    if (!(await health())) return;   // port is free
  }
  console.error(c.r(`  could not free port ${port} — kill it by hand`));
  process.exit(1);
}

// ── run one tier ────────────────────────────────────────────────────────────
function runTier(tier) {
  return new Promise((resolve) => {
    const chunks = [];
    const p = spawn(process.execPath, [T(tier)], { stdio: ['ignore', 'pipe', 'pipe'] });
    const grab = (d) => chunks.push(d.toString());
    p.stdout.on('data', grab);
    p.stderr.on('data', grab);
    const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, 300000);
    p.on('close', () => {
      clearTimeout(timer);
      const text = chunks.join('');
      writeFileSync(path.join(LOGS, tier + '.txt'), text);
      const m = text.match(/═══\s*(.+?):\s*(\d+)\s*\/\s*(\d+)\s*passed\s*═══/);
      const conn = /ECONNRESET|Connection terminated|fetch failed|ECONNREFUSED/.test(text);
      const fails = (text.match(/FAILURES:\n([\s\S]*?)(\n\n|$)/) || [])[1] || '';
      resolve({
        tier,
        pass: m ? +m[2] : null,
        total: m ? +m[3] : null,
        connectionDrop: !m && conn,
        failures: fails.split('\n').map((s) => s.trim()).filter(Boolean),
      });
    });
  });
}

// ── main ────────────────────────────────────────────────────────────────────
console.log('');
console.log(c.b('  Live verification') + c.dim(`  ·  ${tiers.length} suites  ·  ${BASE}`));
console.log(c.dim('  ─────────────────────────────────────────────────────'));

const results = [];
for (const tier of tiers) {
  process.stdout.write(`  ${tier.padEnd(8)} `);
  if (!(await startServer(tier))) { results.push({ tier, pass: null, total: null, bootFailed: true }); continue; }

  let r = await runTier(tier);
  // A hosted Postgres drops connections under back-to-back suites. That is not a failure.
  if (r.connectionDrop) {
    process.stdout.write(c.y('connection dropped, retrying… '));
    await stopServer();
    await sleep(15000);
    if (await startServer(tier)) r = await runTier(tier);
  }

  if (r.pass === null) console.log(c.r('CRASHED') + c.dim(`  → ${LOGS}/${tier}.txt`));
  else if (r.pass === r.total) console.log(c.g(`${r.pass}/${r.total}`));
  else console.log(c.y(`${r.pass}/${r.total}`));

  results.push(r);
  await sleep(12000); // let the database breathe before the next suite
}
await stopServer();

// ── summary ─────────────────────────────────────────────────────────────────
const done = results.filter((r) => r.pass !== null);
const pass = done.reduce((a, r) => a + r.pass, 0);
const total = done.reduce((a, r) => a + r.total, 0);
const crashed = results.filter((r) => r.pass === null);

console.log(c.dim('  ─────────────────────────────────────────────────────'));
console.log('  ' + c.b(`${pass}/${total}`) + c.dim(`  across ${done.length} suites`));
if (crashed.length) console.log('  ' + c.r(`${crashed.length} suite(s) did not report: ${crashed.map((r) => r.tier).join(', ')}`));

const failing = done.filter((r) => r.pass !== r.total);
if (failing.length) {
  console.log('');
  for (const r of failing) {
    console.log(c.y(`  ${r.tier}`) + c.dim(` — ${r.total - r.pass} failing`));
    for (const f of r.failures.slice(0, 6)) console.log(c.dim('    ' + f));
  }
}

// ── coverage ────────────────────────────────────────────────────────────────
if (existsSync(path.join(HERE,'coverage.mjs')) && existsSync('.coverage')) {
  try {
    const { buildReport } = await import('./coverage.mjs');
    const rep = buildReport();
    console.log('');
    console.log('  ' + c.b(`${rep.covered}/${rep.declared}`) + c.dim(` routes exercised (${rep.pct}%) · ${rep.totalRequests} requests`));
    const missed = rep.rows.filter((x) => x.count === 0);
    if (missed.length) {
      console.log(c.dim('    not covered: ' + missed.slice(0, 6).map((x) => x.method + ' ' + x.path).join(', ') +
        (missed.length > 6 ? ` …+${missed.length - 6}` : '')));
    }
  } catch (e) { console.log(c.dim('  coverage report unavailable — ' + e.message)); }
}

console.log('');
console.log(c.dim(`  logs: ${LOGS}/`));
console.log('');
process.exit(crashed.length || failing.length ? 1 : 0);
