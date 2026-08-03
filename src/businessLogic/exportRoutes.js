import express from 'express';
import { requireAuth, requireRole } from '../middleware/authMiddleware.js';
import { sendCSV, exportToSheet, exportToDrive } from './exportService.js';
import { pool } from '../db/pg.js';

const router = express.Router();

const ALLOWED_ENTITIES = ['accounts', 'customers', 'expenses', 'invoices', 'payments', 'transactions'];

// Shared by every export destination so the tenant scope and the row cap can never
// drift between the CSV download and the Sheets/Drive pushes.
async function fetchExportRows(rawEntity, tenantId) {
  const entity = String(rawEntity).replace(/[^a-z_]/g, '');
  if (!ALLOWED_ENTITIES.includes(entity)) {
    throw Object.assign(new Error('Invalid entity for export'), { status: 400 });
  }
  const { rows } = await pool.query(
    'SELECT * FROM "' + entity + '" WHERE tenant_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 10000',
    [tenantId]
  );
  return { entity, rows };
}

router.get('/:entity', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const { entity, rows } = await fetchExportRows(req.params.entity, req.context.tenant_id);
    sendCSV(res, rows, entity + '_export_' + new Date().toISOString().split('T')[0] + '.csv');
  } catch (err) { if (err && err.status) return res.status(err.status).json({ error: err.message }); console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

/**
 * POST /api/export/:entity/sheet
 *   Body: { sheetName? } — defaults to the entity name
 *   Writes the same tenant-scoped rows the CSV export returns into the sheet tab.
 */
router.post('/:entity/sheet', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const { entity, rows } = await fetchExportRows(req.params.entity, req.context.tenant_id);
    const sheetName = (req.body && req.body.sheetName) || entity;
    if (typeof sheetName !== 'string') {
      return res.status(400).json({ error: 'sheetName must be a string' });
    }
    const result = await exportToSheet(rows, sheetName);
    res.json({ data: { destination: 'sheets', sheetName, rows: rows.length, result } });
  } catch (err) {
    if (err.code === 'SHEETS_NOT_CONFIGURED') {
      return res.status(503).json({ error: 'Google Sheets is not configured on this server' });
    }
    if (err && err.status) return res.status(err.status).json({ error: err.message }); console.error(err); res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/export/:entity/drive
 *   Body: { filename? } — defaults to <entity>_export_<date>.csv
 *   Uploads the same tenant-scoped rows the CSV export returns as a Drive file.
 */
router.post('/:entity/drive', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const { entity, rows } = await fetchExportRows(req.params.entity, req.context.tenant_id);
    const filename = (req.body && req.body.filename) ||
      entity + '_export_' + new Date().toISOString().split('T')[0] + '.csv';
    if (typeof filename !== 'string') {
      return res.status(400).json({ error: 'filename must be a string' });
    }
    const file = await exportToDrive(rows, filename);
    res.json({ data: { destination: 'drive', rows: rows.length, file } });
  } catch (err) {
    if (err.code === 'DRIVE_NOT_CONFIGURED') {
      return res.status(503).json({ error: 'Google Drive is not configured on this server' });
    }
    if (err && err.status) return res.status(err.status).json({ error: err.message }); console.error(err); res.status(500).json({ error: 'Internal server error' });
  }
});

export function registerExportRoutes(app) { app.use('/api/export', router); }
