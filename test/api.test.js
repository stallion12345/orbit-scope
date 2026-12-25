import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/api.js';
import { seedFixtures } from '../src/seed.js';
import { effectiveTier, effectiveClass, reconciliationSummary } from '../src/views.js';
import { createReporter } from '../src/middleware/report.js';
import { KNOWN_CHANNEL_WASM_HASHES } from '../src/config.js';
import { FIXTURES } from './helpers/fake-rpc.js';

const MERCHANT = 'GBWYBOKYYCUZB64KUGOKLTMKUV5FYZSTAVP43HZXRHMPBGQIJ3455U6I';
const XLM = { chain: 'stellar', network: 'testnet', assetId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC' };
const CHANNEL = 'CDH63CA3AZ3APIOWVOTPXAMZN4YX2Q5KZCYJQ4VJSJ7AQPGPRXAFBEC2';
const watch = {
  merchants: [],
  facilitatorAccounts: new Set(['GC5OLUZ4WANPN6VT7YGTK2SRMZG762KOVKJXHWIO4K57UBASO2FMNRET', 'GC6CSXBV4C6RL3HEDTW57KXYXSSXKAWKGYDEOSATXM3XNKXSR2VRYN3K']),
  knownChannelWasmHashes: new Set(KNOWN_CHANNEL_WASM_HASHES),
};

async function withApi(fn, opts = {}) {
  const store = openDb(':memory:');
  seedFixtures(store, { watch, includeSynthetic: false });
  const server = createApp(store, opts).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ url, store, get: async (p) => (await fetch(url + p)).json() });
  } finally {
    await new Promise((r) => server.close(r));
  }
}
const post = (url, body, headers = {}) => fetch(`${url}/api/receipts`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('effectiveTier: confirmed only with a confirming receipt', () => {
  assert.equal(effectiveTier({ tier: 'unclassified', confirmed_receipt_id: null }), 'unclassified');
  assert.equal(effectiveTier({ tier: 'probable', confirmed_receipt_id: null }), 'probable');
  assert.equal(effectiveTier({ tier: 'unclassified', confirmed_receipt_id: 'r1' }), 'confirmed');
  assert.equal(effectiveTier({ tier: 'probable', confirmed_receipt_id: 'r2' }), 'confirmed');
  assert.equal(effectiveClass({ class: 'transfer', confirmed_receipt_id: 'r1' }, { protocol: 'mpp-charge' }), 'mpp_charge');
  assert.equal(effectiveClass({ class: 'transfer', confirmed_receipt_id: null }, { protocol: 'mpp-charge' }), 'transfer');
  assert.equal(effectiveClass({ class: 'transfer', confirmed_receipt_id: 'r1' }, { protocol: 'x402' }), 'x402');
});

test('seeded demo: payments show class, tier, effectiveTier, evidence, origin', async () => {
  await withApi(async ({ get }) => {
    const health = await get('/api/health');
    assert.equal(health.networkName, 'Stellar Testnet');
    assert.equal(health.mode, 'live');
    assert.equal(health.notice, undefined, 'the old notice text is gone');
    assert.equal(health.rawTransactions, 6);
    const { payments } = await get('/api/payments');
    assert.equal(payments.length, 6);
    const by = Object.fromEntries(payments.map((p) => [p.txHash, p]));
    for (const p of payments) {
      assert.equal(p.origin, 'recorded');
      assert.ok(Array.isArray(p.evidence) && p.evidence.length > 0);
      assert.ok(p.class && p.tier && p.effectiveTier);
    }
    // recorded mpp-charge receipts confirm the two charges
    const SPONSORED = 'f9be4c245d411d0e28f687fed72b7dfafd51330d717ad3dd3576724794349185';
    for (const h of [FIXTURES['mpp-charge-pull'], FIXTURES['mpp-charge-push'], SPONSORED]) {
      assert.equal(by[h].tier, 'unclassified');
      assert.equal(by[h].effectiveTier, 'confirmed');
      assert.equal(by[h].effectiveClass, 'mpp_charge');
      assert.equal(by[h].amount.display, '0.1000000 XLM');
      assert.equal(by[h].asset.symbol, 'XLM');
    }
    // no x402 receipt was recorded: stays probable
    assert.equal(by[FIXTURES.x402].effectiveTier, 'probable');
    assert.equal(by[FIXTURES['mpp-session-open']].effectiveTier, 'structural');
  });
});

test('channels and reconciliation summary per asset', async () => {
  await withApi(async ({ get }) => {
    const { channels } = await get('/api/channels');
    assert.equal(channels.length, 1);
    assert.equal(channels[0].contractId, CHANNEL);
    assert.equal(channels[0].status, 'closed');
    assert.equal(channels[0].statusInferred, false);
    assert.equal(channels[0].withdrawn.display, '0.3000000 XLM');
    const summary = await get('/api/reconciliation/summary');
    assert.equal(summary.assets.length, 1);
    assert.equal(summary.assets[0].asset.symbol, 'XLM');
    const s = summary.assets[0].bySubject;
    assert.equal(s.receipt.matched.count, 3);
    assert.equal(s.receipt.matched.observed.baseUnits, '3000000');
    assert.equal(s.receipt.session_settled.count, 3);
    assert.equal(s.receipt.session_settled.expected.baseUnits, '3000000');
    assert.equal(s.channel.session_settled.count, 1);
    assert.equal(s.channel.session_settled.expected.baseUnits, '3000000');
    assert.equal(s.channel.session_settled.observed.baseUnits, '3000000');
    assert.equal(s.tx.unreported.count, 1); // the x402 settlement
    assert.equal(s.tx.unreported.observed.baseUnits, '1000000');
    assert.equal((await get('/api/reconciliation/summary?asset=USDC')).assets.length, 0);
    const { receipts } = await get('/api/receipts');
    assert.equal(receipts.length, 6);
    assert.ok(receipts.every((r) => r.reconciliation && r.origin === 'recorded'));
  });
});

test('asset and origin filters', async () => {
  await withApi(async ({ url, get }) => {
    assert.equal((await get('/api/payments?asset=XLM')).count, 6);
    assert.equal((await get('/api/payments?asset=USDC')).count, 0);
    assert.equal((await get('/api/payments?origin=synthetic')).count, 0);
    assert.equal((await fetch(`${url}/api/payments?asset=BTC`)).status, 400);
    assert.equal((await fetch(`${url}/api/payments?origin=x`)).status, 400);
  });
});

test('POST /api/receipts: created, idempotent, conflict, validation, reconciliation', async () => {
  await withApi(async ({ url, get }) => {
    const body = { receiptId: 'x402:test', protocol: 'x402', merchant: MERCHANT, asset: XLM, amount: '1000000', reference: FIXTURES.x402, resource: '/paid', reportedAt: '2026-12-24T10:58:00.000Z' };
    const r1 = await post(url, body);
    assert.equal(r1.status, 201);
    const j1 = await r1.json();
    assert.equal(j1.reconciliation.status, 'matched');
    const p = (await get('/api/payments')).payments.find((x) => x.txHash === FIXTURES.x402);
    assert.equal(p.tier, 'probable');
    assert.equal(p.effectiveTier, 'confirmed');
    assert.equal(p.confirmedByReceipt, 'x402:test');

    const r2 = await post(url, body);
    assert.equal(r2.status, 200);
    assert.equal((await r2.json()).status, 'exists');
    assert.equal((await post(url, { ...body, amount: '2' })).status, 409);
    assert.equal((await get('/api/receipts')).count, 7);

    const bad = await post(url, { ...body, receiptId: 'bad', amount: '1.5' });
    assert.equal(bad.status, 400);
    assert.ok((await bad.json()).details.some((d) => d.startsWith('amount')));
    assert.equal((await post(url, '{not json')).status, 400);
    assert.equal((await post(url, { ...body, receiptId: 'rec', origin: 'recorded' })).status, 400);
  });
});

test('POST /api/receipts requires the bearer token when RECEIPT_TOKEN is configured', async () => {
  await withApi(async ({ url }) => {
    const body = { receiptId: 'tok', protocol: 'x402', merchant: MERCHANT, asset: XLM, amount: '1000000', reference: FIXTURES.x402, resource: '/paid', reportedAt: '2026-12-24T10:58:00.000Z' };
    assert.equal((await post(url, body)).status, 401);
    assert.equal((await post(url, body, { authorization: 'Bearer s3cret' })).status, 201);
  }, { receiptToken: 's3cret' });
});

test('reporter posts a deterministic receipt and never throws', async () => {
  await withApi(async ({ url }) => {
    const report = createReporter({ apiUrl: url, merchant: MERCHANT, asset: XLM, origin: 'synthetic', log: () => {} });
    const a = await report({ protocol: 'x402', amount: 1000000n, reference: FIXTURES.x402, resource: '/paid' });
    assert.equal(a.status, 201);
    assert.equal(a.receiptId, `x402:${FIXTURES.x402}`);
    const bad = await report({ protocol: 'x402', amount: '0', reference: FIXTURES.x402, resource: '/paid', receiptId: 'zero' });
    assert.equal(bad.ok, false);
    const down = createReporter({ apiUrl: 'http://127.0.0.1:1', merchant: MERCHANT, asset: XLM, log: () => {} });
    assert.equal((await down({ protocol: 'x402', amount: '1', reference: FIXTURES.x402, resource: '/p' })).ok, false);
  });
});

test('summary never adds amounts across assets', () => {
  const rows = [
    { subject_type: 'receipt', status: 'matched', asset_chain: 'stellar', asset_network: 'testnet', asset_id: XLM.assetId, expected_amount: '5', observed_amount: '5' },
    { subject_type: 'receipt', status: 'matched', asset_chain: 'stellar', asset_network: 'testnet', asset_id: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA', expected_amount: '7', observed_amount: '7' },
  ];
  const s = reconciliationSummary(rows);
  assert.equal(s.assets.length, 2);
  const totals = Object.fromEntries(s.assets.map((a) => [a.asset.symbol, a.bySubject.receipt.matched.observed.baseUnits]));
  assert.deepEqual(totals, { XLM: '5', USDC: '7' });
});

test('seeding is idempotent', () => {
  const store = openDb(':memory:');
  const a = seedFixtures(store, { watch, includeSynthetic: false });
  const b = seedFixtures(store, { watch, includeSynthetic: false });
  assert.deepEqual(a.receipts, { created: 6, exists: 0, conflict: 0 });
  assert.deepEqual(b.receipts, { created: 0, exists: 6, conflict: 0 });
  assert.equal(store.countRawTx(), 6);
  assert.equal(store.listReceipts().length, 6);
  assert.equal(store.listReconciliation().length, a.reconciliationResults);
});

test('dashboard is served with a strict CSP and the JSON index moved to /api', async () => {
  await withApi(async ({ url, get }) => {
    const page = await fetch(`${url}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
    const html = await page.text();
    assert.match(html, /OrbitScope/);
    assert.doesNotMatch(html, /no monetary value/);
    for (const f of ['/app.js', '/styles.css']) assert.equal((await fetch(url + f)).status, 200, f);
    assert.equal((await get('/api')).endpoints.length > 0, true);
    assert.equal((await fetch(`${url}/api/nope`)).status, 404);
  });
});

test('dashboard data: origins, meta, attention list, payment and channel summaries', async () => {
  const { TIER_HELP, needsAttention } = await import('../src/views.js');
  assert.equal(TIER_HELP.probable, 'probable: submitted by a known x402 facilitator, not confirmed by a receipt');
  assert.equal(needsAttention({ status: 'amount_mismatch', subject_type: 'receipt' }), true);
  assert.equal(needsAttention({ status: 'refundable_channel', subject_type: 'channel' }), true);
  assert.equal(needsAttention({ status: 'refundable_channel', subject_type: 'receipt' }), false, 'channel statuses are listed once, on the channel');
  assert.equal(needsAttention({ status: 'matched', subject_type: 'receipt' }), false);
  assert.equal(needsAttention({ status: 'unreported', subject_type: 'tx' }), false);

  await withApi(async ({ get }) => {
    const h = await get('/api/health');
    assert.deepEqual(h.origins.transactions, { live: 0, recorded: 6, synthetic: 0 });
    assert.deepEqual(h.origins.receipts, { live: 0, recorded: 6, synthetic: 0 });
    const m = await get('/api/meta');
    assert.equal(m.tierHelp.probable, TIER_HELP.probable);
    assert.equal(m.staleAfterSeconds, 3600);
    assert.match(m.staleThresholdNote, /configured threshold/);
    // the recorded data has no exceptions
    assert.equal((await get('/api/reconciliation?attention=1')).count, 0);
    const all = await get('/api/reconciliation');
    assert.ok(all.results.every((r) => typeof r.needsAttention === 'boolean' && r.statusHelp));
    const unreported = all.results.find((r) => r.status === 'unreported');
    assert.equal(unreported.link, `https://stellar.expert/explorer/testnet/tx/${FIXTURES.x402}`);
    const s = await get('/api/reconciliation/summary');
    const xlm = s.payments.assets.find((a) => a.asset.symbol === 'XLM');
    assert.deepEqual(Object.fromEntries(Object.entries(xlm.byTier).map(([t, v]) => [t, [v.count, v.total.baseUnits]])), {
      confirmed: [3, '3000000'], structural: [2, '13000000'], probable: [1, '1000000'],
    });
    const { channels } = await get('/api/channels');
    assert.equal(channels[0].reconciliation.status, 'session_settled');
    assert.equal(channels[0].reconciliation.reportedTotal.display, '0.3000000 XLM');
    assert.equal(channels[0].reconciliation.settled.display, '0.3000000 XLM');
    const { payments } = await get('/api/payments?tier=confirmed');
    assert.equal(payments.length, 3);
    assert.ok(payments.every((p) => p.label === 'MPP charge (confirmed by receipt)'));
    // a plain transfer is never labelled as an MPP/agent payment without a receipt
    const probable = (await get('/api/payments?tier=probable')).payments;
    assert.equal(probable[0].label, 'x402 settlement');
  });
});

test('a transfer without a receipt is labelled as a plain transfer', async () => {
  const { paymentView } = await import('../src/views.js');
  const v = paymentView({ tx_hash: 'a'.repeat(64), class: 'transfer', tier: 'unclassified', confirmed_receipt_id: null, evidence: [], asset_id: null, amount: null });
  assert.equal(v.effectiveClass, 'transfer');
  assert.equal(v.label, 'SAC transfer (no protocol marker)');
  assert.match(v.tierHelp, /not known to be an agent or MPP payment/);
});
