// Minimal JSON API (Express 5). Read endpoints plus POST /api/receipts.
// Binds to 127.0.0.1 by default. If RECEIPT_TOKEN is set, POST /api/receipts requires "Authorization: Bearer <token>".
import express from 'express';
import { validateReceipt, ReceiptValidationError } from './receipts.js';
import { reconcileStore } from './reconcile-run.js';
import { paymentView, channelView, receiptView, reconciliationSummary, TESTNET_NOTICE } from './views.js';

const ASSET_FILTERS = new Set(['all', 'XLM', 'USDC']);

/**
 * @param {ReturnType<import('./db.js').openDb>} store
 * @param {{ merchants?: string[], receiptToken?: string|null }} [opts]
 */
export function createApp(store, { merchants = [], receiptToken = process.env.RECEIPT_TOKEN || null } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb', strict: true }));

  const meta = () => ({ network: 'testnet', notice: TESTNET_NOTICE });
  const assetFilter = (req, res) => {
    const a = req.query.asset ?? 'all';
    if (!ASSET_FILTERS.has(a)) {
      res.status(400).json({ error: `asset must be one of ${[...ASSET_FILTERS].join(', ')}` });
      return null;
    }
    return a;
  };
  const matchesAsset = (filter, asset) => filter === 'all' || asset?.symbol === filter;
  const receiptsById = () => new Map(store.listReceipts().map((r) => [r.receipt_id, r]));

  app.get('/', (_req, res) => res.json({
    ...meta(),
    service: 'OrbitScope API (dashboard not built yet)',
    endpoints: ['GET /api/health', 'GET /api/payments?asset=all|XLM|USDC&origin=live|recorded|synthetic', 'GET /api/channels', 'GET /api/receipts', 'GET /api/reconciliation/summary', 'POST /api/receipts'],
  }));

  app.get('/api/health', (_req, res) => {
    res.json({ ...meta(), status: 'ok', rawTransactions: store.countRawTx(), payments: store.listPayments().length, receipts: store.listReceipts().length, channels: store.listChannels().length, latestStoredLedger: store.maxStoredLedger() });
  });

  app.get('/api/payments', (req, res) => {
    const filter = assetFilter(req, res);
    if (!filter) return;
    const origin = req.query.origin;
    if (origin !== undefined && !['live', 'recorded', 'synthetic'].includes(origin)) return res.status(400).json({ error: 'origin must be live, recorded or synthetic' });
    const byId = receiptsById();
    const payments = store.listPayments().map((p) => paymentView(p, byId)).filter((p) => matchesAsset(filter, p.asset) && (!origin || p.origin === origin));
    res.json({ ...meta(), asset: filter, count: payments.length, payments });
  });

  app.get('/api/channels', (_req, res) => {
    res.json({ ...meta(), channels: store.listChannels().map(channelView) });
  });

  app.get('/api/receipts', (req, res) => {
    const filter = assetFilter(req, res);
    if (!filter) return;
    const recon = new Map(store.listReconciliation().filter((r) => r.subject_type === 'receipt').map((r) => [r.subject_id, r]));
    const receipts = store.listReceipts().map((r) => receiptView(r, recon)).filter((r) => matchesAsset(filter, r.asset));
    res.json({ ...meta(), count: receipts.length, receipts });
  });

  app.get('/api/reconciliation/summary', (req, res) => {
    const filter = assetFilter(req, res);
    if (!filter) return;
    const summary = reconciliationSummary(store.listReconciliation());
    summary.assets = summary.assets.filter((a) => matchesAsset(filter, a.asset));
    res.json({ ...meta(), ...summary });
  });

  app.post('/api/receipts', (req, res) => {
    if (receiptToken && req.get('authorization') !== `Bearer ${receiptToken}`) return res.status(401).json({ error: 'missing or wrong bearer token' });
    let validated;
    try {
      validated = validateReceipt(req.body);
    } catch (e) {
      if (e instanceof ReceiptValidationError) return res.status(400).json({ error: 'invalid receipt', details: e.errors });
      throw e;
    }
    const outcome = store.insertReceipt(validated.receipt, { origin: validated.origin });
    if (outcome === 'conflict') return res.status(409).json({ error: `receiptId ${validated.receipt.receiptId} already exists with a different body` });
    if (outcome === 'created') reconcileStore(store, { merchants });
    const rec = store.listReconciliation().find((r) => r.subject_type === 'receipt' && r.subject_id === validated.receipt.receiptId);
    res.status(outcome === 'created' ? 201 : 200).json({ status: outcome, receiptId: validated.receipt.receiptId, reconciliation: rec ? { status: rec.status, evidence: rec.evidence } : null });
  });

  app.use((_req, res) => res.status(404).json({ error: 'not found' }));
  // Malformed JSON and other errors: no stack traces to the client.
  app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'body is not valid JSON' });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'body too large' });
    console.error('api error:', err?.message);
    res.status(500).json({ error: 'internal error' });
  });
  return app;
}

/** Start listening. Returns { server, url }. */
export function startApi(store, { port = Number(process.env.PORT || 3000), host = process.env.HOST || '127.0.0.1', ...opts } = {}) {
  const app = createApp(store, opts);
  return new Promise((resolve) => {
    const server = app.listen(port, host, () => {
      const addr = server.address();
      resolve({ server, url: `http://${host}:${addr.port}` });
    });
  });
}
