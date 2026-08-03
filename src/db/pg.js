/**
 * 🗄️ PostgreSQL Direct Client
 * Used for migrations and raw SQL queries.
 *
 * RLS context binding: when a request has bound a tenant context (requireAuth
 * calls rlsContext.run), every pool.query on that request runs on a dedicated
 * connection inside a transaction that sets TRANSACTION-LOCAL GUCs
 * (app.tenant_id / app.role) — the values Postgres row-level-security policies
 * filter on. No bound context (migrations, cron, pre-auth) → a plain pooled
 * query, unchanged. Transaction-local (set_config(..., true)) auto-resets at
 * COMMIT, so a tenant's context can never leak to the next request that reuses
 * the connection — the one footgun of RLS-over-a-pool, closed by construction.
 */

import pg from 'pg';
import dotenv from 'dotenv';
import { AsyncLocalStorage } from 'node:async_hooks';

// BUG-28: override:true because dotenv does NOT replace a variable already present
// in process.env. A gate or a developer shell exporting DATABASE_URL silently won
// over the generated .env, so the app talked to a different database than the one it
// shipped with. The acceptance gate ran against a stale host while .env named another
// and reported a meaningless result. A wrong answer is bad; a silently wrong one is
// worse. The generated .env is the authority.
dotenv.config({ override: true });

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error(
    'Missing DATABASE_URL in .env\n' +
    'Get it from: Supabase Dashboard → Project Settings → Database → Connection string'
  );
}

// Per-request RLS context. requireAuth binds { tenantId, role } for the life of
// the request; ctxQuery reads it to set the DB session GUCs the policies filter on.
export const rlsContext = new AsyncLocalStorage();

/**
 * Run trusted server-side work (cron jobs, background workers, digests) that
 * legitimately spans every tenant. Sets app.system='on', which the RLS policies
 * accept as an escape hatch — without it a scheduled job has no request context
 * and would read zero rows from every tenant-scoped table.
 *
 * SECURITY: only ever call this from server-owned code paths. It is never
 * reachable from a request handler and never derived from user input.
 */
export function runAsSystem(fn) {
  return rlsContext.run({ system: true }, fn);
}

const _pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
  options: '-c timezone=UTC',
  min: 2,
  max: process.env.DB_POOL_MAX ? parseInt(process.env.DB_POOL_MAX) : 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  statement_timeout: 30000,
  application_name: process.env.npm_package_name || 'backend',
});

_pool.on('error', (err) => {
  console.error('Unexpected DB pool error:', err.message);
});

// Every checked-out client gets its own 'error' listener. Without one, a
// server-side disconnect on a borrowed connection is an unhandled 'error'
// event and Node exits the process.
async function _connect() {
  const client = await _pool.connect();
  if (!client._forgxErrorBound) {
    client._forgxErrorBound = true;
    client.on('error', (err) => console.error('DB client error:', err && err.message));
  }
  return client;
}

// Context-aware query. With a bound tenant, run on ONE connection inside a
// transaction with transaction-local GUCs so RLS policies enforce; otherwise a
// plain pooled query (migrations / cron / pre-auth paths are unchanged).
async function ctxQuery(text, params) {
  const ctx = rlsContext.getStore();
  if (!ctx || (!ctx.tenantId && !ctx.system)) return _pool.query(text, params);
  const client = await _connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.role', $2, true), set_config('app.system', $3, true)", [String(ctx.tenantId || ''), String(ctx.role || ''), ctx.system ? 'on' : 'off']);
    const result = await client.query(text, params);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
}

// Context-aware connect for MANUAL transactions (pool.connect() → BEGIN → …).
// A bound request/system context binds the RLS GUCs at SESSION scope so they
// persist across the caller's own BEGIN/COMMIT and every query on this client.
// Our GUCs are cleared on release so a recycled connection can never carry one
// tenant's context to the next borrower; if the reset fails the connection is
// DESTROYED rather than returned dirty. No bound context → a plain client.
async function ctxConnect() {
  const client = await _connect();
  const ctx = rlsContext.getStore();
  if (!ctx || (!ctx.tenantId && !ctx.system)) return client;
  await client.query("SELECT set_config('app.tenant_id', $1, false), set_config('app.role', $2, false), set_config('app.system', $3, false)", [String(ctx.tenantId || ''), String(ctx.role || ''), ctx.system ? 'on' : 'off']);
  const _release = client.release.bind(client);
  let _released = false;
  client.release = (err) => {
    if (_released) return;
    _released = true;
    if (err) return _release(err);
    client.query("SELECT set_config('app.tenant_id', '', false), set_config('app.role', '', false), set_config('app.system', '', false)")
      .then(() => _release())
      .catch(() => _release(new Error('rls context reset failed')));
  };
  return client;
}

// Proxy the pool: .query and .connect are context-aware; on/end/etc. pass
// straight through to the real pool, so admin/infra paths are untouched.
export const pool = new Proxy(_pool, {
  get(target, prop, receiver) {
    if (prop === 'query') return ctxQuery;
    if (prop === 'connect') return ctxConnect;
    const value = Reflect.get(target, prop, receiver);
    return typeof value === 'function' ? value.bind(target) : value;
  },
});

export async function query(text, params) {
  const start = Date.now();
  const result = await pool.query(text, params);
  const duration = Date.now() - start;
  if (duration > 1000) {
    console.warn('⚠️ Slow query (' + duration + 'ms):', text.substring(0, 100));
  }
  return result;
}

export default pool;
