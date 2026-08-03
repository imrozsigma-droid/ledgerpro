/**
 * 📋 Audit Middleware
 * Auto-logs all write operations (POST, PUT, PATCH, DELETE).
 */

import { logAudit } from '../audit/auditService.js';
import { pool } from '../db/pg.js';

// Entity path segment → real table name. Generated from the spec, so a request
// path can never introduce a table name into SQL: an unlisted segment is skipped.
const _AUDIT_TABLES = {"account":"accounts","accounts":"accounts","customer":"customers","customers":"customers","expense":"expenses","expenses":"expenses","invoice":"invoices","invoices":"invoices","payment":"payments","payments":"payments","transaction":"transactions","transactions":"transactions"};

const _UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const _SENSITIVE = /(password|secret|token|api[_-]?key|authorization|cookie|cvv|card[_-]?number|ssn|stripe_|_intent_id|_charge_id|_secret)/i;

function redactAudit(value, depth = 0) {
  if (value === null || typeof value !== 'object' || depth > 6) return value;
  if (Array.isArray(value)) return value.map((v) => redactAudit(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = _SENSITIVE.test(k) ? '[redacted]' : redactAudit(v, depth + 1);
  }
  return out;
}

/**
 * Express middleware that logs audit events after response
 */
export async function auditMiddleware(req, res, next) {
  // Only audit write operations
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    return next();
  }

  // Skip health/admin routes
  if (req.path.startsWith('/health') || req.path.startsWith('/api/v1/admin')) {
    return next();
  }

  // Auth has its own dedicated append-only trail (auth_audit_log) with a schema
  // built for it. Auditing it here filed /auth/login as entity 'login'.
  if (req.path.startsWith('/auth') || req.path.startsWith('/api/auth')) {
    return next();
  }

  // Capture the BEFORE image while it still exists. res.json fires after the
  // write, so a diff computed there can only ever see the new value — that is why
  // before_data and changes were permanently NULL.
  let _before = null;
  if (req.method !== 'POST') {
    const _p = req.path.split('/').filter(Boolean);
    const _seg = (_p[1] || '').toLowerCase();
    const _table = Object.prototype.hasOwnProperty.call(_AUDIT_TABLES, _seg) ? _AUDIT_TABLES[_seg] : null;
    const _id = _p[2] || null;
    if (_table && _id && _UUID_RE.test(_id) && req.context?.tenant_id) {
      try {
        const { rows } = await pool.query(
          'SELECT * FROM "' + _table + '" WHERE id = $1 AND tenant_id = $2',
          [_id, req.context.tenant_id]
        );
        if (rows.length) _before = redactAudit(rows[0]);
      } catch (err) {
        // Never let audit capture break the request it is auditing, but never
        // hide it either — a silently absent before-image is the original bug.
        console.error('[audit] could not capture before-image for ' + _table + ':', err.message);
      }
    }
  }

  const originalJson = res.json.bind(res);

  res.json = function(body) {
    // Extract entity info from path
    const pathParts = req.path.split('/').filter(Boolean);
    const _rawSeg = (pathParts[1] || '').toLowerCase();
    // Only a segment that maps to a REAL table names an entity. Anything else is
    // labelled by its namespace instead of inventing one (/auth/login → 'login').
    const entityType = Object.prototype.hasOwnProperty.call(_AUDIT_TABLES, _rawSeg)
      ? _rawSeg.replace(/s$/, '')
      : (pathParts[0] || 'unknown');
    const entityId = pathParts[2] || null;

    const actionMap = { POST: 'create', PUT: 'update', PATCH: 'update', DELETE: 'delete' };

    // Log async (don't block response)
    logAudit({
      action: actionMap[req.method] || req.method.toLowerCase(),
      entityType,
      entityId,
      userId: req.context?.user_id || null,
      tenantId: req.context?.tenant_id || null,
      before: _before,
      after: res.statusCode < 400 ? redactAudit(body) : null,
      metadata: {
        ip: req.ip || req.headers['x-forwarded-for'],
        userAgent: req.headers['user-agent'],
        requestId: req.requestId,
      },
    }).catch((err) => console.error('Audit log failed:', err.message));

    return originalJson(body);
  };

  next();
}
