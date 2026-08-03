/**
 * 🔔 Spec-declared notifications (auto-generated, deterministic).
 *
 * Each binding comes from a "Notify:" line in the spec — nothing here was
 * inferred. Handlers are fire-and-forget: a failed notification is logged and
 * can never fail or slow the API request that triggered it.
 */
import { subscribe } from './dispatcher.js';
import { pool } from '../db/pg.js';

const BINDINGS = [
  {
    "entity": "transaction",
    "state": "posted",
    "event": "posted",
    "channel": "email",
    "recipient": "owner"
  },
  {
    "entity": "invoice",
    "state": "sent",
    "event": "sent",
    "channel": "email",
    "recipient": "customer"
  },
  {
    "entity": "expense",
    "state": "approved",
    "event": "approved",
    "channel": "email",
    "recipient": "owner"
  }
];

const MAX_ADMIN_RECIPIENTS = 20;

// Per-entity SUBJECT contact source: the entity a record is ABOUT (via a declared FK)
// that actually carries the column. Empty when the spec declares no such relationship.
const SUBJECT_CONTACT = {
  "invoice": {
    "email": {
      "table": "customers",
      "fk": "customer_id"
    },
    "phone": {
      "table": "customers",
      "fk": "customer_id"
    }
  }
};

// A recipient the spec NAMED ("email customer") — resolved from the record's own
// <recipient>_id. Consulted before SUBJECT_CONTACT because the two can disagree:
// a ride BELONGS TO its driver, so the subject is the driver, while "email passenger"
// asks for someone else entirely.
const RECIPIENT_REF = {
  "invoice": {
    "customer": {
      "fk": "customer_id",
      "table": "customers",
      "kind": "entity"
    }
  }
};

async function resolveRecipients(tenantId, record, recipient, channel, entity) {
  const column = channel === 'sms' ? 'phone' : 'email';

  const named = RECIPIENT_REF[entity] && RECIPIENT_REF[entity][recipient];
  if (named) {
    // A named recipient that resolves to nobody must NOT fall through to the
    // record's owner — mailing the wrong party is the bug this exists to fix.
    // The NULL case counts as 'resolves to nobody' (RideLink M8): the previous
    // guard required record[named.fk] to be truthy, so an admin-created record
    // whose subject FK was never set skipped this branch ENTIRELY and fell
    // through to owner_id — the staff member who typed it in, not the customer
    // the spec named. Refusing to send beats notifying the wrong person.
    if (!record || !record[named.fk]) {
      console.warn('[notify] ' + entity + '.' + recipient + ' is not set on record '
        + ((record && record.id) || '?') + ' — no ' + column + ' recipient resolved, nothing sent');
      return [];
    }
    const { rows } = await pool.query(
      `SELECT ${column} FROM ${named.table} WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL AND ${column} IS NOT NULL`,
      [record[named.fk], tenantId]
    );
    return rows.map(r => r[column]).filter(Boolean);
  }

  // The record's SUBJECT wins over its creator: an appointment's confirmation belongs
  // to the patient, not to the receptionist who booked it.
  const subject = SUBJECT_CONTACT[entity] && SUBJECT_CONTACT[entity][column];
  if (subject && recipient !== 'admins' && record && record[subject.fk]) {
    const { rows } = await pool.query(
      `SELECT ${column} FROM ${subject.table} WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL AND ${column} IS NOT NULL`,
      [record[subject.fk], tenantId]
    );
    const hit = rows.map(r => r[column]).filter(Boolean);
    if (hit.length) return hit;
  }

  // No table other than the subject's carries a phone — users has email only. Rather
  // than issue a query that throws 42703 and gets swallowed, resolve to nobody.
  if (column === 'phone') return [];

  if (recipient === 'admins') {
    const { rows } = await pool.query(
      `SELECT ${column} FROM users WHERE tenant_id = $1 AND role = 'admin' AND deleted_at IS NULL AND ${column} IS NOT NULL LIMIT ${MAX_ADMIN_RECIPIENTS}`,
      [tenantId]
    );
    return rows.map(r => r[column]).filter(Boolean);
  }
  const ownerId = record && (record.owner_id || record.created_by || record.user_id);
  if (ownerId) {
    const { rows } = await pool.query(
      `SELECT ${column} FROM users WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
      [ownerId, tenantId]
    );
    if (rows.length) return rows.map(r => r[column]).filter(Boolean);
  }
  // The record carries no owner column (e.g. invites) — fall back to the WORKSPACE
  // owner(s): the tenant's role='owner' users. Without this, "Notify: owner" on such
  // an entity resolved to [] and silently sent nothing (M3).
  const { rows: owners } = await pool.query(
    `SELECT ${column} FROM users WHERE tenant_id = $1 AND role = 'owner' AND deleted_at IS NULL AND ${column} IS NOT NULL LIMIT ${MAX_ADMIN_RECIPIENTS}`,
    [tenantId]
  );
  return owners.map(r => r[column]).filter(Boolean);
}

// Channel senders resolve lazily so a missing optional service can never
// crash boot — an unavailable channel logs a warning per event instead.
async function sendViaEmail(to, subject, text) {
  try {
    // The provider-agnostic email service is ALWAYS generated (RC5). It respects
    // EMAIL_PROVIDER and routes to whatever transport the spec declared — SES/Gmail/
    // SendGrid/Mailgun/SMTP, or console in dev — so Notify: emails work with no
    // credentials locally and use the declared service in prod. Single entry point,
    // no dangling fallback to a module that may not be generated.
    const svc = await import('../email/emailService.js');
    if (typeof svc.sendEmail !== 'function') throw new Error('sendEmail not exported');
    // RideLink L5: this built the HTML body as '<p>' + text + '</p>' with no escaping.
    // The text carries record values (addresses, names, free-text comments), so any '<'
    // in real data became live markup in an outbound email — HTML injection into a
    // message sent under the operator's name. Escaped inline rather than importing
    // templateEngine.js, which is only emitted when something else already imports it
    // (BUG-20) — an import that may not resolve is the dangling-fallback trap the comment
    // above warns about.
    const _esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    await svc.sendEmail({ to, subject, text, html: '<p>' + _esc(text) + '</p>' });
  } catch (err) {
    console.warn('[notify] email to ' + to + ' failed: ' + (err && err.message));
  }
}

function buildMessage(entity, state) {
  const label = entity.charAt(0).toUpperCase() + entity.slice(1);
  return {
    subject: label + ' ' + state,
    text:    'Your ' + entity + ' is now ' + state + '.',
  };
}

export function registerNotifySubscribers() {
  for (const b of BINDINGS) {
    subscribe(b.entity + '.' + (b.event || b.state), async (payload) => {
      try {
        const record = payload && payload.data ? (payload.data[b.entity] || payload.data.record || payload.data) : {};
        const recipients = await resolveRecipients(payload.tenantId, record, b.recipient, b.channel, b.entity);
        if (recipients.length === 0) return;
        const { subject, text } = buildMessage(b.entity, b.state);
        for (const to of recipients) {
          await sendViaEmail(to, subject, text);
        }
      } catch (err) {
        console.warn('[notify] ' + b.entity + '.' + b.state + ' handler error: ' + (err && err.message));
      }
    });
    console.log('   🔔 notify: ' + b.channel + ' ' + b.recipient + ' ← ' + b.entity + '.' + b.state);
  }
}
