/**
 * ✅ Approval Workflow Service
 * Entity-agnostic: submit → pending_review → approved / rejected
 */
import { pool } from '../db/pg.js';

export async function submitForApproval(tenantId, entityType, entityId, requestedBy, note = '') {
  const { rows: dupe } = await pool.query(
    `SELECT id FROM approvals
     WHERE tenant_id = $1 AND entity_type = $2 AND entity_id = $3
     AND status = 'pending_review' AND deleted_at IS NULL`,
    [tenantId, entityType, entityId]
  );
  if (dupe.length > 0) throw Object.assign(new Error('Already pending review'), { status: 409 });

  const { rows } = await pool.query(
    `INSERT INTO approvals (tenant_id, entity_type, entity_id, status, requested_by, note, created_at, updated_at)
     VALUES ($1, $2, $3, 'pending_review', $4, $5, NOW(), NOW())
     RETURNING id, status, created_at`,
    [tenantId, entityType, entityId, requestedBy, note]
  );
  return rows[0];
}

export async function approveRequest(tenantId, approvalId, reviewedBy, comment = '') {
  const { rows } = await pool.query(
    `UPDATE approvals
     SET status = 'approved', reviewed_by = $3, review_comment = $4, reviewed_at = NOW(), updated_at = NOW()
     WHERE id = $1 AND tenant_id = $2 AND status = 'pending_review' AND deleted_at IS NULL
     RETURNING id, entity_type, entity_id, status`,
    [approvalId, tenantId, reviewedBy, comment]
  );
  if (rows.length === 0) throw Object.assign(new Error('Approval not found or already reviewed'), { status: 404 });
  return rows[0];
}

export async function rejectRequest(tenantId, approvalId, reviewedBy, comment) {
  if (!comment) throw Object.assign(new Error('Rejection reason required'), { status: 400 });
  const { rows } = await pool.query(
    `UPDATE approvals
     SET status = 'rejected', reviewed_by = $3, review_comment = $4, reviewed_at = NOW(), updated_at = NOW()
     WHERE id = $1 AND tenant_id = $2 AND status = 'pending_review' AND deleted_at IS NULL
     RETURNING id, entity_type, entity_id, status`,
    [approvalId, tenantId, reviewedBy, comment]
  );
  if (rows.length === 0) throw Object.assign(new Error('Approval not found or already reviewed'), { status: 404 });
  return rows[0];
}

export async function getPendingApprovals(tenantId, entityType = null, limit = 50, offset = 0) {
  const params = [tenantId, limit, offset];
  const entityFilter = entityType ? ' AND entity_type = $4' : '';
  if (entityType) params.push(entityType);
  const { rows } = await pool.query(
    `SELECT id, entity_type, entity_id, requested_by, note, created_at
     FROM approvals
     WHERE tenant_id = $1 AND status = 'pending_review' AND deleted_at IS NULL` + entityFilter + `
     ORDER BY created_at ASC LIMIT $2 OFFSET $3`,
    params
  );
  return rows;
}

export async function getApprovalStatus(tenantId, entityType, entityId) {
  const { rows } = await pool.query(
    `SELECT id, status, requested_by, reviewed_by, review_comment, reviewed_at, created_at
     FROM approvals
     WHERE tenant_id = $1 AND entity_type = $2 AND entity_id = $3 AND deleted_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    [tenantId, entityType, entityId]
  );
  return rows[0] || null;
}
