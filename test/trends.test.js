// Sparklines and deltas render only with sufficient real data; time-range and bucket filters really filter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../src/db.js';
import { createApp, VERSION } from '../src/api.js';
import { seedFixtures } from '../src/seed.js';
import { KNOWN_CHANNEL_WASM_HASHES } from '../src/config.js';
import { bucketize, sparkline, delta, buildOverview, receiptMatchRate, SPARKLINE_MIN_BUCKETS, DELTA_MIN_PREVIOUS_PAYMENTS } from '../src/overview.js';
import { fetchLatestLedger } from '../src/network-info.js';

const HOUR = 3600 * 1000;
const T0 = Date.parse('2026-12-24T00:00:00.000Z');
const items = (hours) => hours.map((h) => ({ t: T0 + h * HOUR, value: 1000000n }));
// Fixed clock for the demo data (transactions on 2026-12-24 10:37 to 13:21 UTC).
const NOW = Date.parse('2026-12-25T12:00:00.000Z');
const watch = {
  merchants: [],
  facilitatorAccounts: new Set(['GC5OLUZ4WANPN6VT7YGTK2SRMZG762KOVKJXHWIO4K57UBASO2FMNRET', 'GC6CSXBV4C6RL3HEDTW57KXYXSSXKAWKGYDEOSATXM3XNKXSR2VRYN3K']),
  knownChannelWasmHashes: new Set(KNOWN_CHANNEL_WASM_HASHES),
};

async function withDemo(fn, opts = {}) {
  const store = openDb(':memory:');
  seedFixtures(store, { watch });
  const server = createApp(store, { mode: 'recorded', labels: new Map(), now: () => NOW, ...opts }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ url, get: async (p) => (await fetch(url + p)).json() });
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}

test('sparkline needs at least 6 non-empty buckets; otherwise null', () => {
  assert.equal(SPARKLINE_MIN_BUCKETS, 6);
  assert.equal(sparkline(bucketize(items([0, 1, 2, 3, 4]), 'hour')), null, '5 buckets: no sparkline');
  assert.equal(sparkline(bucketize(items([0, 2, 4, 6, 8]), 'hour')), null, '9 buckets but only 5 hold data: no sparkline');
});

test('sparkline renders with 6 real buckets, empty buckets stay zero', () => {
  const s = sparkline(bucketize(items([0, 1, 2, 3, 4, 5, 5]), 'hour'));
  assert.equal(s.nonEmpty, 6);
  assert.deepEqual(s.fractions, [0.5, 0.5, 0.5, 0.5, 0.5, 1]);
  const gaps = sparkline(bucketize(items([0, 2, 3, 4, 5, 6]), 'hour'));
  assert.deepEqual(gaps.fractions, [1, 0, 1, 1, 1, 1, 1]);
  assert.equal(sparkline(null), null);
});

test('delta needs a period and at least 5 payments in the previous period of the same length', () => {
  assert.equal(DELTA_MIN_PREVIOUS_PAYMENTS, 5);
  const base = { currentTotal: 10n, previousTotal: 4n };
  assert.equal(delta({ ...base, periodMs: null, previousCount: 50 }), null, 'All: no previous period');
  assert.equal(delta({ ...base, periodMs: 24 * HOUR, previousCount: 4 }), null, '4 previous payments: no delta');
  assert.deepEqual(delta({ ...base, periodMs: 24 * HOUR, previousCount: 5 }), { sign: '+', abs: 6n, previousCount: 5 });
  assert.deepEqual(delta({ currentTotal: 1n, previousTotal: 3n, periodMs: 24 * HOUR, previousCount: 5 }), { sign: '-', abs: 2n, previousCount: 5 });
});

test('buildOverview: delta appears only when the previous period has enough payments', () => {
  const XLM = { key: { chain: 'stellar', network: 'testnet', assetId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC' }, symbol: 'XLM', decimals: 7 };
  const now = T0 + 48 * HOUR;
  const pay = (h, i) => ({ txHash: String(i).padStart(64, '0'), effectiveClass: 'transfer', effectiveTier: 'unclassified', asset: XLM, amount: { baseUnits: '1000000' }, payer: 'GA', payee: 'GB', closedAt: new Date(T0 + h * HOUR).toISOString() });
  const build = (payments) => buildOverview({ payments, rawRows: [], channels: [], reconRows: [], attentionCount: 0, now, since: '24h' });
  const four = [1, 2, 3, 4].map(pay).concat([30].map((h, i) => pay(h, 100 + i)));
  assert.equal(build(four).kpis.settledVolume[0].delta, null);
  const five = [1, 2, 3, 4, 5].map(pay).concat([30, 31].map((h, i) => pay(h, 100 + i)));
  const d = build(five).kpis.settledVolume[0].delta;
  assert.equal(d.sign, '-');
  assert.equal(d.abs.display, '0.3000000 XLM');
  assert.equal(d.previousCount, 5);
});

test('offline demo: no sparkline and no delta anywhere (data is insufficient)', async () => {
  await withDemo(async ({ get }) => {
    for (const since of ['all', '24h', '7d']) {
      const o = await get(`/api/overview?since=${since}`);
      for (const v of o.kpis.settledVolume) {
        assert.equal(v.sparkline, null, `${since}: only 4 hour buckets, below 6`);
        assert.equal(v.delta, null, `${since}: previous period has fewer than 5 settled payments`);
      }
      assert.equal(o.kpis.transactionsIndexedTrend.sparkline, null);
      assert.equal(o.kpis.transactionsIndexedTrend.delta, null);
    }
  });
});

test('since really filters payments and the overview', async () => {
  await withDemo(async ({ url, get }) => {
    const all = await get('/api/payments');
    const day = await get('/api/payments?since=24h');
    const week = await get('/api/payments?since=7d');
    assert.equal(all.count, 12);
    assert.equal(week.count, 12);
    // after 2026-12-24T12:00Z: the 6 synthetic transactions (12:32-12:33) and the sponsored charge (13:21)
    assert.equal(day.count, 7);
    assert.ok(day.payments.every((p) => Date.parse(p.closedAt) >= NOW - 24 * HOUR));
    assert.equal(day.filters.since, '24h');
    const o = await get('/api/overview?since=24h');
    assert.equal(o.range.since, '24h');
    assert.equal(o.range.from, '2026-12-24T12:00:00.000Z');
    assert.equal(o.kpis.transactionsIndexed, 7);
    assert.equal(o.activityByClass.total, 7);
    for (const bad of ['/api/payments?since=1h', '/api/overview?since=yesterday', '/api/overview?unit=week']) {
      const r = await fetch(url + bad);
      await r.text();
      assert.equal(r.status, 400, bad);
    }
  });
});

test('bucket unit: hour qualifies for the volume chart, day shows the reason', async () => {
  await withDemo(async ({ get }) => {
    const hour = (await get('/api/overview?unit=hour')).volumeOverTime.find((v) => v.asset.symbol === 'XLM');
    assert.equal(hour.available, true);
    assert.equal(hour.unit, 'hour');
    assert.equal(hour.buckets.length, 4);
    const day = (await get('/api/overview?unit=day')).volumeOverTime.find((v) => v.asset.symbol === 'XLM');
    assert.equal(day.available, false);
    assert.match(day.reason, /at least 3 day buckets; this asset has 10 in 1/);
  });
});

test('KPIs: unique payers and receipt reconciliation rate from real data', async () => {
  assert.deepEqual(receiptMatchRate([]), { matched: 0, total: 0, percent: null });
  await withDemo(async ({ get }) => {
    const k = (await get('/api/overview')).kpis;
    // every settled payment in the demo was paid by the agent account (channel closes attributed to the funder)
    assert.equal(k.uniquePayers, 1);
    // receipts: 6 matched + 7 session_settled of 16; amount_mismatch, duplicate_reference and not_found are not matched
    assert.deepEqual(k.reconciliation, { matched: 13, total: 16, percent: 81 });
  });
});

test('meta exposes the package version used in the footer', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(VERSION, pkg.version);
  await withDemo(async ({ get }) => {
    assert.equal((await get('/api/meta')).version, pkg.version);
  });
});

test('fetchLatestLedger keeps the HTTP status code on failure', async () => {
  const status = (code) => async () => ({ ok: false, status: code, json: async () => ({}) });
  await assert.rejects(fetchLatestLedger({ fetchImpl: status(403) }), (e) => e.status === 403);
  await assert.rejects(fetchLatestLedger({ fetchImpl: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); } }), (e) => e.code === 'ENOTFOUND');
  const ok = await fetchLatestLedger({ fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ result: { sequence: 7, protocolVersion: 30 } }) }) });
  assert.deepEqual(ok, { sequence: 7, protocolVersion: 30 });
});
