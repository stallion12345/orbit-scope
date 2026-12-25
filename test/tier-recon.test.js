// Task 14: the tier summary splits structural into channel closes (settled) and channel opens (deposited, locked) and
// its settled rows add up to the Settled volume KPI; the Reconciliation KPI separates payment and session receipts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/api.js';
import { seedFixtures } from '../src/seed.js';
import { KNOWN_CHANNEL_WASM_HASHES } from '../src/config.js';
import { receiptBreakdown } from '../src/overview.js';
import { paymentSummary } from '../src/views.js';

const NOW = Date.parse('2026-12-25T12:00:00.000Z');
const watch = {
  merchants: [],
  facilitatorAccounts: new Set(['GC5OLUZ4WANPN6VT7YGTK2SRMZG762KOVKJXHWIO4K57UBASO2FMNRET', 'GC6CSXBV4C6RL3HEDTW57KXYXSSXKAWKGYDEOSATXM3XNKXSR2VRYN3K']),
  knownChannelWasmHashes: new Set(KNOWN_CHANNEL_WASM_HASHES),
};

async function withDemo(fn) {
  const store = openDb(':memory:');
  seedFixtures(store, { watch });
  const server = createApp(store, { mode: 'recorded', labels: new Map(), now: () => NOW }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ get: async (p) => (await fetch(url + p)).json() });
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}

const XLM = { symbol: 'XLM', decimals: 7, key: { chain: 'stellar', network: 'testnet', assetId: 'CXLM' } };
const pay = (effectiveClass, effectiveTier, baseUnits) => ({ effectiveClass, effectiveTier, asset: XLM, amount: { baseUnits } });

test('paymentSummary: structural splits into settled closes and locked opens; settled sums the settled rows', () => {
  const s = paymentSummary([
    pay('mpp_channel_open', 'structural', '10000000'),
    pay('mpp_channel_close', 'structural', '4000000'),
    pay('mpp_charge', 'confirmed', '1000000'),
    pay('failed', 'unclassified', '500000'),
  ]).assets[0];
  assert.deepEqual(s.rows.map((r) => [r.tier, r.settled, r.count, r.total.baseUnits]), [
    ['confirmed', true, 1, '1000000'],
    ['structural', true, 1, '4000000'],
    ['structural', false, 1, '10000000'],
    ['unclassified', false, 1, '500000'],
  ]);
  assert.match(s.rows[1].label, /channel closes: settled/);
  assert.match(s.rows[2].label, /channel opens: deposited \(locked/);
  assert.deepEqual([s.settled.count, s.settled.total.baseUnits], [2, '5000000']);
  assert.deepEqual([s.notSettled.count, s.notSettled.total.baseUnits], [2, '10500000']);
  // the unsplit view is unchanged
  assert.deepEqual(s.byTier.structural.total.baseUnits, '14000000');
});

test('demo: the tier summary settled total equals the Settled volume KPI for every asset', async () => {
  await withDemo(async ({ get }) => {
    const kpi = (await get('/api/overview?since=all')).kpis.settledVolume;
    const sum = (await get('/api/reconciliation/summary')).payments;
    assert.ok(kpi.length > 0);
    assert.match(sum.note, /add up to the Settled volume KPI/);
    for (const v of kpi) {
      const a = sum.assets.find((x) => x.asset.key.assetId === v.asset.key.assetId);
      assert.ok(a, `summary for ${v.asset.symbol}`);
      assert.equal(a.settled.total.baseUnits, v.total.baseUnits, `${v.asset.symbol} settled total`);
      assert.equal(a.settled.count, v.count, `${v.asset.symbol} settled count`);
      const settledRows = a.rows.filter((r) => r.settled).reduce((t, r) => t + BigInt(r.total.baseUnits), 0n);
      assert.equal(settledRows.toString(), v.total.baseUnits);
    }
    const xlm = sum.assets.find((x) => x.asset.symbol === 'XLM');
    const opens = xlm.rows.find((r) => r.tier === 'structural' && !r.settled);
    const closes = xlm.rows.find((r) => r.tier === 'structural' && r.settled);
    assert.ok(opens && closes, 'demo has channel opens and closes');
    assert.equal(BigInt(xlm.byTier.structural.total.baseUnits), BigInt(opens.total.baseUnits) + BigInt(closes.total.baseUnits));
  });
});

test('receiptBreakdown: payment receipts count matched, session receipts count session_settled', () => {
  const byId = new Map([['a', { protocol: 'mpp-charge' }], ['b', { protocol: 'x402' }], ['c', { protocol: 'mpp-session' }], ['d', { protocol: 'mpp-session' }]]);
  const rows = [
    { subject_id: 'a', status: 'matched' }, { subject_id: 'b', status: 'amount_mismatch' },
    { subject_id: 'c', status: 'session_settled' }, { subject_id: 'd', status: 'session_open' },
    { subject_id: 'x', status: 'not_found', evidence: { protocol: 'x402' } },
  ];
  assert.deepEqual(receiptBreakdown(rows, byId), {
    payment: { matched: 1, total: 3, percent: 33 },
    session: { settled: 1, total: 2, percent: 50 },
  });
  assert.deepEqual(receiptBreakdown([]), { payment: { matched: 0, total: 0, percent: null }, session: { settled: 0, total: 0, percent: null } });
});

test('demo: Reconciliation KPI reports payment and session receipts separately, plus open exceptions', async () => {
  await withDemo(async ({ get }) => {
    const k = (await get('/api/overview')).kpis;
    // payment receipts: 6 matched; amount_mismatch, duplicate_reference and not_found are not. Session: 7 of 7 settled.
    assert.deepEqual(k.receipts, { payment: { matched: 6, total: 9, percent: 67 }, session: { settled: 7, total: 7, percent: 100 } });
    assert.equal(k.receipts.payment.total + k.receipts.session.total, k.reconciliation.total);
    assert.equal(k.openExceptions, 3);
  });
});
