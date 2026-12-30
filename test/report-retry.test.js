// What really happens when the reporter sends the same paid request's receipt twice (src/middleware/report.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/api.js';
import { seedFixtures } from '../src/seed.js';
import { loadWatchConfig } from '../src/watch.js';
import { createReporter } from '../src/middleware/report.js';
import { XLM_SAC_TESTNET } from '@stellar/mpp';

const HASH = '2846dc930bc679933c759fed5b086293ab1397d4361c6d776508e596b4167761'; // recorded x402 settlement, no receipt yet
const RECEIPT_ID = `x402:${HASH}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withApi(fn) {
  const store = openDb(':memory:');
  seedFixtures(store, { watch: loadWatchConfig({ env: {} }) });
  const server = createApp(store, { mode: 'recorded', labels: new Map(), receiptToken: null }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const apiUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ store, apiUrl, row: store.getPayment(HASH) });
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    store.close();
  }
}

const reporterFor = (apiUrl, row, logs) => createReporter({
  apiUrl, merchant: row.payee, asset: { chain: 'stellar', network: 'testnet', assetId: XLM_SAC_TESTNET }, log: (m) => logs.push(m),
});
const paid = (row) => ({ protocol: 'x402', amount: '1000000', reference: HASH, resource: '/weather', payer: row.payer });
const receiptRows = (store) => store.listReceipts().filter((r) => r.receipt_id === RECEIPT_ID);

test('the same receipt reported twice: the first is created, the retry is rejected with 409, and no duplicate row appears', async () => {
  await withApi(async ({ store, apiUrl, row }) => {
    const logs = [];
    const report = reporterFor(apiUrl, row, logs);
    const totalBefore = store.listReceipts().length;

    const first = await report(paid(row));
    assert.equal(first.status, 201);
    assert.equal(first.body.status, 'created');
    assert.equal(first.receiptId, RECEIPT_ID);
    const stored = receiptRows(store);
    assert.equal(stored.length, 1);

    await sleep(25); // the reporter stamps reportedAt from the clock, so a later retry carries a different timestamp
    const second = await report(paid(row));
    assert.equal(second.status, 409, 'the retry is NOT idempotent: its reportedAt differs, so the body differs');
    assert.equal(second.ok, false);
    assert.equal(second.receiptId, RECEIPT_ID, 'same deterministic receiptId');
    assert.match(second.body.error, /already exists with a different body/);

    assert.equal(store.listReceipts().length, totalBefore + 1, 'no duplicate row');
    const after = receiptRows(store);
    assert.equal(after.length, 1);
    assert.equal(after[0].reported_at, stored[0].reported_at, 'the first receipt is kept unchanged');
    assert.equal(logs.length, 1, 'the retry is logged as a rejection, the paid request is unaffected');
    assert.match(logs[0], /rejected: HTTP 409/);
  });
});

test('a retry is only idempotent (200 "exists") when the body is byte-identical, including reportedAt', async () => {
  await withApi(async ({ store, apiUrl, row }) => {
    const body = {
      receiptId: RECEIPT_ID, protocol: 'x402', merchant: row.payee, payer: row.payer,
      asset: { chain: 'stellar', network: 'testnet', assetId: XLM_SAC_TESTNET },
      amount: '1000000', reference: HASH, resource: '/weather', reportedAt: new Date().toISOString(), origin: 'live',
    };
    const post = async (b) => {
      const r = await fetch(`${apiUrl}/api/receipts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
      return { status: r.status, json: await r.json() };
    };
    const a = await post(body);
    const b = await post(body);
    assert.deepEqual([a.status, a.json.status], [201, 'created']);
    assert.deepEqual([b.status, b.json.status], [200, 'exists']);
    assert.equal(receiptRows(store).length, 1);
  });
});
