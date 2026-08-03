import express from 'express';
import { requireAuth, requireRole } from '../middleware/authMiddleware.js';
import { createLedgerEntry, reverseLedgerEntry, getAccountBalance, getAccountLedger } from './ledgerService.js';

const router = express.Router();

router.post('/entry', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const { debit_account, credit_account, amount_cents, reference_type, reference_id, description } = req.body;
    const result = await createLedgerEntry(req.context.tenant_id, debit_account, credit_account, amount_cents, reference_type, reference_id, description);
    res.status(201).json({ data: result });
  } catch (err) { if (err && err.status) return res.status(err.status).json({ error: err.message }); console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

router.post('/reverse/:pairId', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const result = await reverseLedgerEntry(req.context.tenant_id, req.params.pairId, req.body.reason);
    res.json({ data: result });
  } catch (err) { if (err && err.status) return res.status(err.status).json({ error: err.message }); console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

router.get('/balance/:account', requireAuth, async (req, res) => {
  try {
    const balance = await getAccountBalance(req.context.tenant_id, req.params.account);
    res.json({ data: balance });
  } catch (err) { if (err && err.status) return res.status(err.status).json({ error: err.message }); console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

router.get('/entries/:account', requireAuth, async (req, res) => {
  try {
    const limit = Math.min(100, parseInt(req.query.limit) || 50);
    const offset = parseInt(req.query.offset) || 0;
    const entries = await getAccountLedger(req.context.tenant_id, req.params.account, limit, offset);
    res.json({ data: entries });
  } catch (err) { if (err && err.status) return res.status(err.status).json({ error: err.message }); console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

export function registerLedgerRoutes(app) { app.use('/api/ledger', router); }
