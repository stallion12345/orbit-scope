// "Integrate in 5 minutes": the README snippet is examples/merchant-report.js, and that code path really posts a receipt
// to a real OrbitScope API, which reconciles it against the ledger data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../src/db.js';
import { createApp } from '../src/api.js';
import { seedFixtures } from '../src/seed.js';
import { loadWatchConfig } from '../src/watch.js';
import { createMerchantApp } from '../examples/merchant-report.js';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const HASH = '2846dc930bc679933c759fed5b086293ab1397d4361c6d776508e596b4167761'; // recorded x402 settlement: probable, no receipt
const RECEIPT_ID = `x402:${HASH}`;

const listen = async (app) => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
};
const close = async (...servers) => {
  for (const s of servers) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
};
// Always drain the body: an unread response keeps its socket (and the test process) alive for about a minute.
const statusOf = async (url) => {
  const r = await fetch(url);
  await r.text();
  return r.status;
};
const waitFor = async (fn, ms = 10000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for the receipt');
    await new Promise((r) => setTimeout(r, 50));
  }
};

async function withSetup(fn, { receiptToken = null } = {}) {
  const store = openDb(':memory:');
  seedFixtures(store, { watch: loadWatchConfig({ env: {} }) });
  const api = await listen(createApp(store, { mode: 'recorded', labels: new Map(), receiptToken }));
  const row = store.getPayment(HASH);
  const settle = (req, res, next) => { res.locals.settle = { success: true, transaction: HASH, payer: row.payer }; next(); };
  const get = async (p) => (await fetch(api.url + p)).json();
  try {
    await fn({ store, api, row, settle, get });
  } finally {
    await close(api.server);
    store.close();
  }
}

test('the README snippet is exactly examples/merchant-report.js', () => {
  const readme = read('../README.md');
  const section = readme.slice(readme.indexOf('## Integrate in 5 minutes'));
  assert.ok(section.length > 0, 'README has the section');
  const m = section.match(/```js\n([\s\S]*?)```/);
  assert.ok(m, 'the section has a js block');
  assert.equal(m[1], read('../examples/merchant-report.js'));
  for (const v of ['ORBITSCOPE_API_URL', 'MERCHANT_PUBLIC', 'RECEIPT_TOKEN']) assert.ok(section.includes(`\`${v}\``), `${v} is documented`);
});

test('a paid request makes the snippet post a receipt that reconciles and confirms the payment', async () => {
  await withSetup(async ({ row, api, settle, get }) => {
    assert.equal(row.class, 'x402');
    assert.equal(row.tier, 'probable');
    assert.equal(row.amount, '1000000', 'the snippet charges 1000000 base units, matching this transaction');
    const before = await get('/api/payments');
    assert.equal(before.payments.find((p) => p.txHash === HASH).effectiveTier, 'probable');

    const merchant = await listen(createMerchantApp({ paymentMiddleware: settle, env: { ORBITSCOPE_API_URL: api.url, MERCHANT_PUBLIC: row.payee } }));
    try {
      const res = await fetch(`${merchant.url}/weather`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { forecast: 'sunny' });

      const receipt = await waitFor(async () => (await get('/api/receipts')).receipts.find((r) => r.receiptId === RECEIPT_ID));
      assert.equal(receipt.protocol, 'x402');
      assert.equal(receipt.merchant, row.payee);
      assert.equal(receipt.payer, row.payer);
      assert.equal(receipt.reference, HASH);
      assert.equal(receipt.resource, '/weather');
      assert.equal(receipt.amount.baseUnits, '1000000');
      assert.equal(receipt.asset.symbol, 'XLM');
      assert.equal(receipt.origin, 'live');
      assert.equal(receipt.reconciliation.status, 'matched');

      const after = (await get('/api/payments')).payments.find((p) => p.txHash === HASH);
      assert.equal(after.tier, 'probable', 'the classifier tier does not change');
      assert.equal(after.effectiveTier, 'confirmed', 'only the matching receipt confirms it');
      assert.equal(after.confirmedByReceipt, RECEIPT_ID);
    } finally {
      await close(merchant.server);
    }
  });
});

test('with RECEIPT_TOKEN the snippet sends the bearer token; without it the API rejects, and the paid request is unaffected', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  await withSetup(async ({ row, api, settle, get }) => {
    const wrong = await listen(createMerchantApp({ paymentMiddleware: settle, env: { ORBITSCOPE_API_URL: api.url, MERCHANT_PUBLIC: row.payee } }));
    try {
      assert.equal(await statusOf(`${wrong.url}/weather`), 200, 'the paid response does not depend on reporting');
      await waitFor(() => warn.mock.calls.some((c) => /rejected: HTTP 401/.test(String(c.arguments[0]))));
      assert.equal((await get('/api/receipts')).receipts.some((r) => r.receiptId === RECEIPT_ID), false);
    } finally {
      await close(wrong.server);
    }

    const right = await listen(createMerchantApp({ paymentMiddleware: settle, env: { ORBITSCOPE_API_URL: api.url, MERCHANT_PUBLIC: row.payee, RECEIPT_TOKEN: 'test-token' } }));
    try {
      assert.equal(await statusOf(`${right.url}/weather`), 200);
      const receipt = await waitFor(async () => (await get('/api/receipts')).receipts.find((r) => r.receiptId === RECEIPT_ID));
      assert.equal(receipt.reconciliation.status, 'matched');
    } finally {
      await close(right.server);
    }
  }, { receiptToken: 'test-token' });
});

test('nothing is reported when no payment was settled, and an unreachable OrbitScope never breaks the response', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  await withSetup(async ({ row, api, settle, get }) => {
    const count = async () => (await get('/api/receipts')).count;
    const base = await count();

    const unpaid = await listen(createMerchantApp({ paymentMiddleware: (_req, _res, next) => next(), env: { ORBITSCOPE_API_URL: api.url, MERCHANT_PUBLIC: row.payee } }));
    try {
      assert.equal(await statusOf(`${unpaid.url}/weather`), 200);
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(await count(), base, 'no settlement, no receipt');
    } finally {
      await close(unpaid.server);
    }

    const down = await listen(createMerchantApp({ paymentMiddleware: settle, env: { ORBITSCOPE_API_URL: 'http://127.0.0.1:1', MERCHANT_PUBLIC: row.payee } }));
    try {
      assert.equal(await statusOf(`${down.url}/weather`), 200);
      await waitFor(() => warn.mock.calls.some((c) => /not reported/.test(String(c.arguments[0]))));
    } finally {
      await close(down.server);
    }
  });
});
