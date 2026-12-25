// JSON API (Express 5) plus the static dashboard in public/ (plain HTML/CSS/JS, no build step).
// Binds to 127.0.0.1 by default. If RECEIPT_TOKEN is set, POST /api/receipts requires "Authorization: Bearer <token>".
import express from 'express';
import { fileURLToPath } from 'node:url';
import { validateReceipt, ReceiptValidationError } from './receipts.js';
import { reconcileStore, staleAfterSecondsFromEnv } from './reconcile-run.js';
import {
  paymentView, channelView, receiptView, reconciliationSummary, reconciliationView, paymentSummary, reconciliationByTx, toCsv,
  NETWORK_NAME, TIER_HELP, STATUS_HELP, CLASS_LABELS, ATTENTION_STATUSES, ORIGIN_HELP, needsAttention,
} from './views.js';
import { ORIGINS } from './db.js';
import { buildOverview, rangeMs, checkUnit, RANGES } from './overview.js';
import { readFileSync } from 'node:fs';

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
import { makeNetworkInfo } from './network-info.js';
import { loadLabels } from './labels.js';
import { RULE_VERSION } from './classify.js';
import { RECON_VERSION } from './reconcile.js';
import { DECODER_VERSION } from './decode.js';
import { FACILITATOR_SCAN_MAX_LEDGERS } from './poller.js';

export const POLL_CURSOR = 'poll:nextLedger';
export const POLLER_FRESH_MS = 2 * 60 * 1000;

const ASSET_FILTERS = new Set(['all', 'XLM', 'USDC']);
const TIER_FILTERS = new Set(['all', 'unclassified', 'probable', 'structural', 'confirmed']);
const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

/**
 * @param {ReturnType<import('./db.js').openDb>} store
 * @param {{ merchants?: string[], receiptToken?: string|null, staleAfterSeconds?: number }} [opts]
 */
export function createApp(store, {
  merchants = [], receiptToken = process.env.RECEIPT_TOKEN || null, staleAfterSeconds = staleAfterSecondsFromEnv(),
  mode = 'live', networkInfo = null, labels = null, now = Date.now,
} = {}) {
  if (mode !== 'recorded' && mode !== 'live') throw new RangeError(`mode must be 'recorded' or 'live', got ${mode}`);
  const getNetwork = networkInfo ?? makeNetworkInfo({ mode, store });
  const getLabels = () => labels ?? loadLabels().labels;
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

  const meta = () => ({ network: 'testnet', networkName: NETWORK_NAME, mode });
  const views = () => {
    const byId = receiptsById();
    const recon = store.listReconciliation();
    const channels = store.listChannels();
    const reconByTx = reconciliationByTx(recon, byId, channels);
    return { byId, recon, channels, payments: store.listPayments().map((p) => paymentView(p, byId, reconByTx)) };
  };
  const pollerStatus = () => {
    const row = store.getCursorRow(POLL_CURSOR);
    const age = row ? now() - Date.parse(row.updated_at) : null;
    return { running: mode === 'live' && age !== null && age >= 0 && age <= POLLER_FRESH_MS, cursorLedger: row ? Number(row.value) : null, lastUpdate: row?.updated_at ?? null, freshWithinMs: POLLER_FRESH_MS };
  };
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
    endpoints: ['GET /api/health', 'GET /api/meta', 'GET /api/network', 'GET /api/overview',
      'GET /api/payments?asset=all|XLM|USDC&origin=all|live|recorded|synthetic&tier=all|unclassified|probable|structural|confirmed',
      'GET /api/channels', 'GET /api/receipts', 'GET /api/reconciliation?attention=1', 'GET /api/reconciliation/summary',
      'GET /api/export/payments.csv', 'GET /api/export/reconciliation.csv', 'POST /api/receipts'],
  }));

  app.get('/api/health', (_req, res) => {
    const payments = store.listPayments();
    const receipts = store.listReceipts();
    const raw = store.listRawRows();
    res.json({
      ...meta(), status: 'ok', rawTransactions: raw.length, payments: payments.length, receipts: receipts.length,
      channels: store.listChannels().length, latestStoredLedger: store.maxStoredLedger(), oldestStoredLedger: store.minStoredLedger(),
      origins: { transactions: countBy(raw, 'origin'), receipts: countBy(receipts, 'origin') },
      originHelp: ORIGIN_HELP,
      poller: pollerStatus(),
    });
  });

  app.get('/api/network', async (_req, res) => {
    res.json({ ...meta(), ...(await getNetwork()) });
  });

  app.get('/api/meta', (_req, res) => res.json({
    ...meta(), version: VERSION, ranges: Object.keys(RANGES),
    tierHelp: TIER_HELP, statusHelp: STATUS_HELP, classLabels: CLASS_LABELS, attentionStatuses: ATTENTION_STATUSES,
    originHelp: ORIGIN_HELP, ruleVersion: RULE_VERSION, reconVersion: RECON_VERSION, decoderVersion: DECODER_VERSION,
    facilitatorScanMaxLedgers: FACILITATOR_SCAN_MAX_LEDGERS,
    staleAfterSeconds, staleThresholdNote: `"stale" is a configured threshold: open longer than ${staleAfterSeconds} s (CHANNEL_STALE_AFTER_SECONDS). "refundable" comes from the contract's own refund waiting period.`,
    closingNote: "'closing' is inferred: close_start has not been observed on a real transaction",
  }));

  app.get('/api/overview', (req, res) => {
    const since = req.query.since ?? 'all';
    const unit = req.query.unit ?? 'auto';
    try {
      rangeMs(since);
      checkUnit(unit);
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
    const { payments, recon, channels, byId } = views();
    const overview = buildOverview({
      payments, rawRows: store.listRawRows(), channels, reconRows: recon, receiptsById: byId, labels: getLabels(),
      attentionCount: recon.filter(needsAttention).length, now: now(), since, unit,
    });
    res.json({ ...meta(), ...overview });
  });

  const sendCsv = (res, name, columns, rows) => {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.send(toCsv(columns, rows));
  };
  app.get('/api/export/payments.csv', (_req, res) => {
    const { payments } = views();
    sendCsv(res, 'orbitscope-payments.csv',
      ['tx_hash', 'ledger', 'closed_at_utc', 'class', 'tier', 'effective_class', 'effective_tier', 'confirmed_by_receipt', 'asset_symbol', 'asset_contract', 'amount_base_units', 'amount', 'payer', 'payee', 'reconciliation_status', 'origin', 'rule_version', 'explorer'],
      payments.map((p) => ({
        tx_hash: p.txHash, ledger: p.ledger, closed_at_utc: p.closedAt, class: p.class, tier: p.tier, effective_class: p.effectiveClass, effective_tier: p.effectiveTier,
        confirmed_by_receipt: p.confirmedByReceipt, asset_symbol: p.asset?.symbol, asset_contract: p.asset?.key.assetId, amount_base_units: p.amount?.baseUnits, amount: p.amount?.display,
        payer: p.payer, payee: p.payee, reconciliation_status: p.reconciliation?.status, origin: p.origin, rule_version: p.ruleVersion, explorer: p.explorer,
      })));
  });
  app.get('/api/export/reconciliation.csv', (_req, res) => {
    const byId = receiptsById();
    const rows = store.listReconciliation().map((r) => reconciliationView(r, r.subject_type === 'receipt' ? byId.get(r.subject_id) : null));
    sendCsv(res, 'orbitscope-reconciliation.csv',
      ['subject_type', 'subject_id', 'status', 'needs_attention', 'asset_symbol', 'asset_contract', 'expected_base_units', 'observed_base_units', 'reference', 'origin', 'rule_version', 'reasons', 'link'],
      rows.map((r) => ({
        subject_type: r.subjectType, subject_id: r.subjectId, status: r.status, needs_attention: r.needsAttention, asset_symbol: r.asset?.symbol, asset_contract: r.asset?.key.assetId,
        expected_base_units: r.expected?.baseUnits, observed_base_units: r.observed?.baseUnits, reference: r.reference, origin: r.origin, rule_version: r.ruleVersion,
        reasons: (r.evidence?.reasons ?? []).join(' | '), link: r.link,
      })));
  });

  app.get('/api/payments', (req, res) => {
    const asset = filterParam(req, res, 'asset', ASSET_FILTERS);
    if (!asset) return;
    const tier = filterParam(req, res, 'tier', TIER_FILTERS);
    if (!tier) return;
    const origin = originParam(req, res);
    if (!origin) return;
    const since = req.query.since ?? 'all';
    let period;
    try {
      period = rangeMs(since);
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
    const from = period === null ? null : now() - period;
    const all = views().payments;
    const inRange = (p) => from === null || (p.closedAt && Date.parse(p.closedAt) >= from);
    const payments = all.filter((p) => inRange(p) && matchesAsset(asset, p.asset) && (origin === 'all' || p.origin === origin) && (tier === 'all' || p.effectiveTier === tier));
    res.json({ ...meta(), filters: { asset, origin, tier, since }, count: payments.length, total: all.length, payments });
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
    const payments = paymentSummary(views().payments);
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
