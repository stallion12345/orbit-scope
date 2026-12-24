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
  seedFixtures(store, { watch });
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
    assert.equal(health.notice, 'Testnet XLM, no monetary value');
    assert.equal(health.rawTransactions, 5);
    const { payments } = await get('/api/payments');
    assert.equal(payments.length, 5);
    const by = Object.fromEntries(payments.map((p) => [p.txHash, p]));
    for (const p of payments) {
      assert.equal(p.origin, 'recorded');
      assert.ok(Array.isArray(p.evidence) && p.evidence.length > 0);
      assert.ok(p.class && p.tier && p.effectiveTier);
    }
    // recorded mpp-charge receipts confirm the two charges
    for (const l of ['mpp-charge-pull', 'mpp-charge-push']) {
      assert.equal(by[FIXTURES[l]].tier, 'unclassified');
      assert.equal(by[FIXTURES[l]].effectiveTier, 'confirmed');
      assert.equal(by[FIXTURES[l]].effectiveClass, 'mpp_charge');
      assert.equal(by[FIXTURES[l]].amount.display, '0.1000000 XLM');
      assert.equal(by[FIXTURES[l]].asset.symbol, 'XLM');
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
    assert.equal(s.receipt.matched.count, 2);
    assert.equal(s.receipt.matched.observed.baseUnits, '2000000');
    assert.equal(s.receipt.session_settled.count, 3);
    assert.equal(s.receipt.session_settled.expected.baseUnits, '3000000');
    assert.equal(s.channel.session_settled.count, 1);
    assert.equal(s.channel.session_settled.expected.baseUnits, '3000000');
    assert.equal(s.channel.session_settled.observed.baseUnits, '3000000');
    assert.equal(s.tx.unreported.count, 1); // the x402 settlement
    assert.equal(s.tx.unreported.observed.baseUnits, '1000000');
    assert.equal((await get('/api/reconciliation/summary?asset=USDC')).assets.length, 0);
    const { receipts } = await get('/api/receipts');
    assert.equal(receipts.length, 5);
    assert.ok(receipts.every((r) => r.reconciliation && r.origin === 'recorded'));
  });
});

test('asset and origin filters', async () => {
  await withApi(async ({ url, get }) => {
    assert.equal((await get('/api/payments?asset=XLM')).count, 5);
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
    assert.equal((await get('/api/receipts')).count, 6);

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
  const a = seedFixtures(store, { watch });
  const b = seedFixtures(store, { watch });
  assert.deepEqual(a.receipts, { created: 5, exists: 0, conflict: 0 });
  assert.deepEqual(b.receipts, { created: 0, exists: 5, conflict: 0 });
  assert.equal(store.countRawTx(), 5);
  assert.equal(store.listReceipts().length, 5);
  assert.equal(store.listReconciliation().length, a.reconciliationResults);
});
