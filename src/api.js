// JSON API (Express 5) plus the static dashboard in public/ (plain HTML/CSS/JS, no build step).
// Binds to 127.0.0.1 by default. If RECEIPT_TOKEN is set, POST /api/receipts requires "Authorization: Bearer <token>".
import express from 'express';
import { fileURLToPath } from 'node:url';
import { validateReceipt, ReceiptValidationError } from './receipts.js';
import { reconcileStore, staleAfterSecondsFromEnv } from './reconcile-run.js';
import {
  paymentView, channelView, receiptView, reconciliationSummary, reconciliationView, paymentSummary,
  TESTNET_NOTICE, TIER_HELP, STATUS_HELP, CLASS_LABELS, ATTENTION_STATUSES,
} from './views.js';
import { ORIGINS } from './db.js';

const ASSET_FILTERS = new Set(['all', 'XLM', 'USDC']);
const TIER_FILTERS = new Set(['all', 'unclassified', 'probable', 'structural', 'confirmed']);
const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

/**
 * @param {ReturnType<import('./db.js').openDb>} store
 * @param {{ merchants?: string[], receiptToken?: string|null, staleAfterSeconds?: number }} [opts]
 */
export function createApp(store, { merchants = [], receiptToken = process.env.RECEIPT_TOKEN || null, staleAfterSeconds = staleAfterSecondsFromEnv() } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    // The dashboard loads only its own files; nothing inline, nothing external.
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  app.use(express.json({ limit: '16kb', strict: true }));

  const meta = () => ({ network: 'testnet', notice: TESTNET_NOTICE });
  const filterParam = (req, res, name, allowed) => {
    const v = req.query[name] ?? 'all';
    if (!allowed.has(v)) {
      res.status(400).json({ error: `${name} must be one of ${[...allowed].join(', ')}` });
      return null;
    }
    return v;
  };
  const originParam = (req, res) => {
    const o = req.query.origin ?? 'all';
    if (o !== 'all' && !ORIGINS.includes(o)) {
      res.status(400).json({ error: `origin must be all, ${ORIGINS.join(', ')}` });
      return null;
    }
    return o;
  };
  const matchesAsset = (filter, asset) => filter === 'all' || asset?.symbol === filter;
  const receiptsById = () => new Map(store.listReceipts().map((r) => [r.receipt_id, r]));
  const countBy = (rows, key) => Object.fromEntries(ORIGINS.map((o) => [o, rows.filter((r) => r[key] === o).length]));

  app.get('/api', (_req, res) => res.json({
    ...meta(),
    service: 'OrbitScope API; dashboard at /',
    endpoints: ['GET /api/health', 'GET /api/meta', 'GET /api/payments?asset=all|XLM|USDC&origin=all|live|recorded|synthetic&tier=all|unclassified|probable|structural|confirmed',
      'GET /api/channels', 'GET /api/receipts', 'GET /api/reconciliation?attention=1', 'GET /api/reconciliation/summary', 'POST /api/receipts'],
  }));

  app.get('/api/health', (_req, res) => {
    const payments = store.listPayments();
    const receipts = store.listReceipts();
    const raw = store.listRawTxHashes().map((h) => store.getRawTx(h));
    res.json({
      ...meta(), status: 'ok', rawTransactions: raw.length, payments: payments.length, receipts: receipts.length,
      channels: store.listChannels().length, latestStoredLedger: store.maxStoredLedger(),
      origins: { transactions: countBy(raw, 'origin'), receipts: countBy(receipts, 'origin') },
    });
  });

  app.get('/api/meta', (_req, res) => res.json({
    ...meta(), tierHelp: TIER_HELP, statusHelp: STATUS_HELP, classLabels: CLASS_LABELS, attentionStatuses: ATTENTION_STATUSES,
    staleAfterSeconds, staleThresholdNote: `"stale" is a configured threshold: open longer than ${staleAfterSeconds} s (CHANNEL_STALE_AFTER_SECONDS). "refundable" comes from the contract's own refund waiting period.`,
    closingNote: "'closing' is inferred: close_start has not been observed on a real transaction",
  }));

  app.get('/api/payments', (req, res) => {
    const asset = filterParam(req, res, 'asset', ASSET_FILTERS);
    if (!asset) return;
    const tier = filterParam(req, res, 'tier', TIER_FILTERS);
    if (!tier) return;
    const origin = originParam(req, res);
    if (!origin) return;
    const byId = receiptsById();
    const all = store.listPayments().map((p) => paymentView(p, byId));
    const payments = all.filter((p) => matchesAsset(asset, p.asset) && (origin === 'all' || p.origin === origin) && (tier === 'all' || p.effectiveTier === tier));
    res.json({ ...meta(), filters: { asset, origin, tier }, count: payments.length, total: all.length, payments });
  });

  app.get('/api/channels', (_req, res) => {
    const recon = new Map(store.listReconciliation().filter((r) => r.subject_type === 'channel').map((r) => [r.subject_id, r]));
    res.json({ ...meta(), channels: store.listChannels().map((c) => channelView(c, recon.get(c.contract_id))) });
  });

  app.get('/api/receipts', (req, res) => {
    const asset = filterParam(req, res, 'asset', ASSET_FILTERS);
    if (!asset) return;
    const recon = new Map(store.listReconciliation().filter((r) => r.subject_type === 'receipt').map((r) => [r.subject_id, r]));
    const receipts = store.listReceipts().map((r) => receiptView(r, recon)).filter((r) => matchesAsset(asset, r.asset));
    res.json({ ...meta(), count: receipts.length, receipts });
  });

  app.get('/api/reconciliation', (req, res) => {
    const byId = receiptsById();
    let rows = store.listReconciliation().map((r) => reconciliationView(r, r.subject_type === 'receipt' ? byId.get(r.subject_id) : null));
    if (req.query.attention === '1') rows = rows.filter((r) => r.needsAttention);
    res.json({ ...meta(), count: rows.length, results: rows });
  });

  app.get('/api/reconciliation/summary', (req, res) => {
    const asset = filterParam(req, res, 'asset', ASSET_FILTERS);
    if (!asset) return;
    const summary = reconciliationSummary(store.listReconciliation());
    summary.assets = summary.assets.filter((a) => matchesAsset(asset, a.asset));
    const byId = receiptsById();
    const payments = paymentSummary(store.listPayments().map((p) => paymentView(p, byId)));
    payments.assets = payments.assets.filter((a) => matchesAsset(asset, a.asset));
    res.json({ ...meta(), ...summary, payments });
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
    if (outcome === 'created') reconcileStore(store, { merchants, staleAfterSeconds });
    const rec = store.listReconciliation().find((r) => r.subject_type === 'receipt' && r.subject_id === validated.receipt.receiptId);
    res.status(outcome === 'created' ? 201 : 200).json({ status: outcome, receiptId: validated.receipt.receiptId, reconciliation: rec ? { status: rec.status, evidence: rec.evidence } : null });
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'not found' }));
  app.use(express.static(PUBLIC_DIR, { index: 'index.html', fallthrough: true }));
  app.use((_req, res) => res.status(404).type('text/plain').send('not found'));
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
