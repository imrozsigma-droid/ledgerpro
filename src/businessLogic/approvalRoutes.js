import express from 'express';
import { requireAuth, requireRole } from '../middleware/authMiddleware.js';
import { submitForApproval, approveRequest, rejectRequest, getPendingApprovals, getApprovalStatus } from './approvalService.js';

const router = express.Router();

router.post('/', requireAuth, async (req, res) => {
  try {
    const { entity_type, entity_id, note } = req.body;
    const result = await submitForApproval(req.context.tenant_id, entity_type, entity_id, req.context.user_id, note);
    res.status(201).json({ data: result });
  } catch (err) { if (err && err.status) return res.status(err.status).json({ error: err.message }); console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

router.patch('/:id/approve', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const result = await approveRequest(req.context.tenant_id, req.params.id, req.context.user_id, req.body.comment);
    res.json({ data: result });
  } catch (err) { if (err && err.status) return res.status(err.status).json({ error: err.message }); console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

router.patch('/:id/reject', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const result = await rejectRequest(req.context.tenant_id, req.params.id, req.context.user_id, req.body.comment);
    res.json({ data: result });
  } catch (err) { if (err && err.status) return res.status(err.status).json({ error: err.message }); console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

router.get('/pending', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const { entity_type, limit, offset } = req.query;
    const rows = await getPendingApprovals(req.context.tenant_id, entity_type, parseInt(limit) || 50, parseInt(offset) || 0);
    res.json({ data: rows });
  } catch (err) { if (err && err.status) return res.status(err.status).json({ error: err.message }); console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

router.get('/status/:entityType/:entityId', requireAuth, async (req, res) => {
  try {
    const result = await getApprovalStatus(req.context.tenant_id, req.params.entityType, req.params.entityId);
    res.json({ data: result });
  } catch (err) { if (err && err.status) return res.status(err.status).json({ error: err.message }); console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

export function registerApprovalRoutes(app) { app.use('/api/approvals', router); }
