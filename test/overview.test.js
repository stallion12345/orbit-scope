import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/api.js';
import { seedFixtures } from '../src/seed.js';
import { KNOWN_CHANNEL_WASM_HASHES } from '../src/config.js';
import { settledVolume, confirmedByReceipt, activityByClass, volumeOverTime, topPayers, recentActivity, SETTLED_CLASSES } from '../src/overview.js';
import { parseLabels } from '../src/labels.js';
import { makeNetworkInfo } from '../src/network-info.js';
import { toCsv, reconciliationByTx } from '../src/views.js';

const MERCHANT = 'GBWYBOKYYCUZB64KUGOKLTMKUV5FYZSTAVP43HZXRHMPBGQIJ3455U6I';
const AGENT = 'GBGJ2AOGHQR6OHV7TIYVD45OYR5UDPCWTJSLT6JGNX45UZLFLX3PNG4F';
const CHANNEL = 'CDH63CA3AZ3APIOWVOTPXAMZN4YX2Q5KZCYJQ4VJSJ7AQPGPRXAFBEC2';
const X402 = '2846dc930bc679933c759fed5b086293ab1397d4361c6d776508e596b4167761';
const XLM = { key: { chain: 'stellar', network: 'testnet', assetId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC' }, symbol: 'XLM', decimals: 7 };
const USDC = { key: { chain: 'stellar', network: 'testnet', assetId: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA' }, symbol: 'USDC', decimals: 7 };
const watch = {
  merchants: [],
  facilitatorAccounts: new Set(['GC5OLUZ4WANPN6VT7YGTK2SRMZG762KOVKJXHWIO4K57UBASO2FMNRET', 'GC6CSXBV4C6RL3HEDTW57KXYXSSXKAWKGYDEOSATXM3XNKXSR2VRYN3K']),
  knownChannelWasmHashes: new Set(KNOWN_CHANNEL_WASM_HASHES),
};

let n = 0;
const pv = (over) => ({ txHash: String(++n).padStart(64, '0'), effectiveClass: 'transfer', effectiveTier: 'unclassified', asset: XLM, amount: { baseUnits: '1000000' }, payer: AGENT, payee: MERCHANT, closedAt: '2026-12-24T10:00:00.000Z', ...over });

async function withApi(fn, opts = {}) {
  const store = openDb(':memory:');
  seedFixtures(store, { watch, includeSynthetic: false });
  const server = createApp(store, { labels: new Map(), ...opts }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ url, store, get: async (p) => (await fetch(url + p)).json() });
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('settled volume is per asset, excludes channel deposits, and never adds assets together', () => {
  const v = settledVolume([
    pv({}), pv({ effectiveClass: 'x402' }), pv({ effectiveClass: 'mpp_charge' }),
    pv({ effectiveClass: 'mpp_channel_close', amount: { baseUnits: '3000000' } }),
    pv({ effectiveClass: 'mpp_channel_open', amount: { baseUnits: '10000000' } }), // excluded: locked deposit
    pv({ effectiveClass: 'failed' }), pv({ effectiveClass: 'other' }),
    pv({ asset: USDC, amount: { baseUnits: '5' } }),
  ]);
  assert.deepEqual(SETTLED_CLASSES, ['transfer', 'mpp_charge', 'x402', 'mpp_channel_close']);
  const by = Object.fromEntries(v.map((e) => [e.asset.symbol, [e.count, e.total.baseUnits, e.total.display]]));
  assert.deepEqual(by, { XLM: [4, '6000000', '0.6000000 XLM'], USDC: [1, '5', '0.0000005 USDC'] });
});

test('confirmed by receipt counts only receipt-confirmable payments', () => {
  const c = confirmedByReceipt([pv({ effectiveClass: 'mpp_charge', effectiveTier: 'confirmed' }), pv({}), pv({ effectiveClass: 'x402', effectiveTier: 'probable' }), pv({ effectiveClass: 'mpp_channel_open', effectiveTier: 'structural' })]);
  assert.deepEqual(c, { confirmed: 1, eligible: 3 });
});

test('activity by class uses real counts and carries the off-chain footnote', () => {
  const a = activityByClass([pv({}), pv({}), pv({ effectiveClass: 'x402' })]);
  assert.equal(a.total, 3);
  assert.deepEqual(a.classes.map((c) => [c.class, c.count]), [['transfer', 2], ['x402', 1]]);
  assert.match(a.footnote, /off-chain/);
  assert.match(a.footnote, /merchant-reported/);
});

test('volume over time: shown only with >= 8 payments in >= 3 buckets; contiguous buckets, no interpolation', () => {
  const at = (h, m = 0) => `2026-12-24T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`;
  const seven = [10, 10, 11, 11, 13, 13, 13].map((h) => pv({ closedAt: at(h) }));
  assert.equal(volumeOverTime(seven)[0].available, false);
  assert.match(volumeOverTime(seven)[0].reason, /at least 8 settled payments in at least 3 hour buckets; this asset has 7 in 3/);
  const twoBuckets = Array.from({ length: 9 }, (_, i) => pv({ closedAt: at(10 + (i % 2)) }));
  assert.equal(volumeOverTime(twoBuckets)[0].available, false);
  const eight = [...seven, pv({ closedAt: at(13, 30), amount: { baseUnits: '3000000' } })];
  const v = volumeOverTime(eight)[0];
  assert.equal(v.available, true);
  assert.equal(v.unit, 'hour');
  assert.deepEqual(v.buckets.map((b) => [b.start.slice(11, 16), b.count, b.total.baseUnits]), [['10:00', 2, '2000000'], ['11:00', 2, '2000000'], ['12:00', 0, '0'], ['13:00', 4, '6000000']]);
  assert.deepEqual(v.buckets.map((b) => b.fraction), [0.3333, 0.3333, 0, 1]);
  // per asset: a second asset is evaluated on its own
  const mixed = volumeOverTime([...eight, pv({ asset: USDC })]);
  assert.equal(mixed.length, 2);
  assert.equal(mixed.find((x) => x.asset.symbol === 'USDC').available, false);
  // long spans use day buckets
  const days = Array.from({ length: 8 }, (_, i) => pv({ closedAt: `2026-12-${String(20 + (i % 4)).padStart(2, '0')}T00:00:00.000Z` }));
  assert.equal(volumeOverTime(days)[0].unit, 'day');
});

test('top payers: per asset, channel close attributed to the channel funder, local labels', () => {
  const t = topPayers(
    [pv({ amount: { baseUnits: '1' } }), pv({ effectiveClass: 'mpp_channel_close', payer: CHANNEL, amount: { baseUnits: '9' } }), pv({ payer: MERCHANT, amount: { baseUnits: '5' } }), pv({ effectiveClass: 'mpp_channel_open', amount: { baseUnits: '100' } })],
    [{ contract_id: CHANNEL, from_address: AGENT }],
    new Map([[AGENT, 'test agent']]),
  );
  assert.equal(t.length, 1);
  assert.deepEqual(t[0].payers.map((p) => [p.address, p.total.baseUnits, p.label]), [[AGENT, '10', 'test agent'], [MERCHANT, '5', null]]);
});

test('recent activity is newest ledger first', () => {
  const rows = [{ hash: 'a'.repeat(64), ledger: 5, closed_at: null, origin: 'live' }, { hash: 'b'.repeat(64), ledger: 9, closed_at: null, origin: 'recorded' }];
  const r = recentActivity(rows, new Map());
  assert.deepEqual(r.map((x) => x.ledger), [9, 5]);
  assert.equal(r[0].label, 'Not derived yet');
});

test('labels: only valid Stellar addresses and short printable labels', () => {
  const { labels, skipped } = parseLabels({ [AGENT]: ' agent ', [CHANNEL]: 'channel', GABC: 'x', [MERCHANT]: 'x'.repeat(41) });
  assert.deepEqual([...labels.entries()], [[AGENT, 'agent'], [CHANNEL, 'channel']]);
  assert.equal(skipped.length, 2);
  assert.equal(parseLabels([]).labels.size, 0);
});

test('network info: recorded mode reports the ledger range and never calls the RPC; live mode uses the RPC with fallback', async () => {
  const store = openDb(':memory:');
  seedFixtures(store, { watch, includeSynthetic: false });
  let calls = 0;
  const rec = await makeNetworkInfo({ mode: 'recorded', store, latestLedger: async () => { calls++; return { sequence: 1 }; } })();
  assert.equal(calls, 0);
  assert.equal(rec.name, 'Stellar Testnet');
  assert.equal(rec.summary, 'recorded data, ledgers 6417000 to 6418962');
  let t = 0;
  const live = makeNetworkInfo({ mode: 'live', store, latestLedger: async () => { calls++; return { sequence: 6420000, protocolVersion: 30 }; }, now: () => t });
  assert.equal((await live()).summary, 'ledger 6420000, protocol 30');
  await live();
  assert.equal(calls, 1, 'cached');
  const down = await makeNetworkInfo({ mode: 'live', store, latestLedger: async () => { throw Object.assign(new Error('HTTP 403'), { status: 403 }); } })();
  assert.equal(down.source, 'stored');
  assert.equal(down.rpcError, 'HTTP 403');
  assert.equal(down.summary, 'RPC unreachable (HTTP 403), showing last indexed ledger 6418962');
  const refused = await makeNetworkInfo({ mode: 'live', store, latestLedger: async () => { throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' }); } })();
  assert.equal(refused.summary, 'RPC unreachable (ECONNREFUSED), showing last indexed ledger 6418962');
  const empty = await makeNetworkInfo({ mode: 'live', store: openDb(':memory:'), latestLedger: async () => { throw new Error('x'); } })();
  assert.equal(empty.summary, 'RPC unreachable (no response), nothing indexed yet');
  assert.throws(() => makeNetworkInfo({ mode: 'x', store }), RangeError);
});

test('CSV: quoting and spreadsheet formula-injection protection', () => {
  const csv = toCsv(['a', 'b'], [{ a: 'x,y', b: '=HYPERLINK("evil")' }, { a: '+1', b: null }, { a: 'line\nbreak', b: '-2' }]);
  assert.equal(csv, 'a,b\r\n"x,y","\'=HYPERLINK(""evil"")"\r\n\'+1,\r\n"line\nbreak",\'-2\r\n');
});

test('reconciliation status per payment row', () => {
  const byId = new Map([['r1', { protocol: 'mpp-charge', reference: 'h1' }], ['r2', { protocol: 'mpp-charge', reference: 'h1' }], ['s', { protocol: 'mpp-session', reference: CHANNEL }]]);
  const m = reconciliationByTx([
    { subject_type: 'receipt', subject_id: 'r2', status: 'duplicate_reference' },
    { subject_type: 'receipt', subject_id: 'r1', status: 'matched' },
    { subject_type: 'receipt', subject_id: 's', status: 'session_settled' },
    { subject_type: 'tx', subject_id: 'h2', status: 'unreported' },
    { subject_type: 'channel', subject_id: CHANNEL, status: 'session_settled' },
  ], byId, [{ contract_id: CHANNEL, open_tx: 'h3', close_tx: 'h4' }]);
  assert.equal(m.get('h1').status, 'matched');
  assert.equal(m.get('h2').status, 'unreported');
  assert.equal(m.get('h3').status, 'session_settled');
  assert.equal(m.get('h4').status, 'session_settled');
});

test('API: health mode and poller status, network, overview, exports', async () => {
  await withApi(async ({ url, get, store }) => {
    const h = await get('/api/health');
    assert.equal(h.mode, 'recorded');
    assert.equal(h.poller.running, false, 'never "running" in recorded mode');
    assert.match(h.originHelp.synthetic, /fault-injection cases/);
    const net = await get('/api/network');
    assert.equal(net.summary, 'recorded data, ledgers 6417000 to 6418962');

    const o = await get('/api/overview');
    assert.equal(o.kpis.transactionsIndexed, 6);
    assert.deepEqual(o.kpis.confirmedByReceipt, { confirmed: 3, eligible: 4 });
    assert.equal(o.kpis.openExceptions, 0);
    // settled: 3 confirmed charges + x402 (0.1 each) + channel withdraw 0.3; the 1 XLM channel deposit is excluded
    assert.deepEqual(o.kpis.settledVolume.map((v) => [v.asset.symbol, v.count, v.total.display]), [['XLM', 5, '0.7000000 XLM']]);
    assert.equal(o.activityByClass.total, 6);
    assert.equal(o.volumeOverTime[0].available, false, 'recorded data has only 5 settled payments');
    assert.equal(o.topPayers[0].payers[0].address, AGENT);
    assert.equal(o.recentActivity[0].ledger, 6418962);

    const { payments } = await get('/api/payments');
    assert.equal(payments.find((p) => p.txHash === X402).reconciliation.status, 'unreported');
    assert.ok(payments.filter((p) => p.reconciliation?.status === 'matched').length === 3);

    const pc = await fetch(`${url}/api/export/payments.csv`);
    assert.match(pc.headers.get('content-type'), /text\/csv/);
    assert.match(pc.headers.get('content-disposition'), /attachment; filename="orbitscope-payments.csv"/);
    const lines = (await pc.text()).trim().split('\r\n');
    assert.equal(lines.length, 7);
    assert.ok(lines[0].split(',').includes('origin'));
    assert.ok(lines.slice(1).every((l) => l.includes(',recorded,')));
    const rc = await (await fetch(`${url}/api/export/reconciliation.csv`)).text();
    assert.ok(rc.split('\r\n')[0].split(',').includes('origin'));
    assert.match(rc, /unreported/);
    void store;
  }, { mode: 'recorded' });
});

test('API: poller counts as running only in live mode with a fresh cursor', async () => {
  await withApi(async ({ get, store }) => {
    assert.equal((await get('/api/health')).poller.running, false, 'no cursor yet');
    store.setCursor('poll:nextLedger', 6420000);
    const h = await get('/api/health');
    assert.equal(h.mode, 'live');
    assert.equal(h.poller.running, true);
    assert.equal(h.poller.cursorLedger, 6420000);
  }, { mode: 'live', networkInfo: async () => ({ name: 'Stellar Testnet', summary: 'test' }) });
  await withApi(async ({ get, store }) => {
    store.setCursor('poll:nextLedger', 1);
    assert.equal((await get('/api/health')).poller.running, false, 'stale cursor');
  }, { mode: 'live', now: () => Date.now() + 10 * 60 * 1000, networkInfo: async () => ({}) });
  assert.throws(() => createApp(openDb(':memory:'), { mode: 'demo' }), RangeError);
});

test('the committed labels example parses cleanly', async () => {
  const { loadLabels } = await import('../src/labels.js');
  const r = loadLabels(new URL('../config/labels.example.json', import.meta.url));
  assert.equal(r.present, true);
  assert.deepEqual(r.skipped, []);
  assert.equal(r.labels.get(MERCHANT), 'demo merchant');
  assert.equal(loadLabels(new URL('../config/does-not-exist.json', import.meta.url)).present, false);
});
