// The offline demo (npm start) loads recorded + synthetic fixtures and must show the thesis:
// exceptions from the fault-injection cases, receipt-confirmed payments, channels and, where the data qualifies,
// the volume chart. Everything comes from committed real testnet fixtures; nothing is generated here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../src/db.js';
import { createApp } from '../src/api.js';
import { seedFixtures } from '../src/seed.js';
import { KNOWN_CHANNEL_WASM_HASHES } from '../src/config.js';

const watch = {
  merchants: [],
  facilitatorAccounts: new Set(['GC5OLUZ4WANPN6VT7YGTK2SRMZG762KOVKJXHWIO4K57UBASO2FMNRET', 'GC6CSXBV4C6RL3HEDTW57KXYXSSXKAWKGYDEOSATXM3XNKXSR2VRYN3K']),
  knownChannelWasmHashes: new Set(KNOWN_CHANNEL_WASM_HASHES),
};
const MISREPORTED = '6e360748686821916b81991d3a7634413641f334ce0130fc4ff1cb1540e015c4';

async function withDemo(fn) {
  const store = openDb(':memory:');
  const seeded = seedFixtures(store, { watch });
  const server = createApp(store, { mode: 'recorded', labels: new Map() }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ seeded, get: async (p) => (await fetch(url + p)).json() });
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('synthetic fixtures are committed real data with the three fault-injection receipts', () => {
  const tx = JSON.parse(readFileSync(new URL('../docs/synthetic-raw/transactions.json', import.meta.url), 'utf8'));
  const rc = JSON.parse(readFileSync(new URL('../docs/synthetic-raw/receipts.json', import.meta.url), 'utf8'));
  assert.equal(tx.transactions.length, 6);
  assert.ok(tx.transactions.every((t) => /^[0-9a-f]{64}$/.test(t.hash) && t.raw.status === 'SUCCESS' && typeof t.raw.envelopeXdr === 'string'));
  const ids = rc.receipts.map((r) => r.receipt.receiptId);
  assert.ok(ids.includes('synthetic-fault:nonexistent-tx'));
  assert.ok(ids.some((i) => i.startsWith('synthetic-fault:duplicate:')));
  assert.ok(rc.receipts.some((r) => r.receipt.reference === MISREPORTED && r.receipt.amount === '1000001'));
});

test('offline demo shows the three exception statuses, confirmed receipts, channels and the volume chart', async () => {
  await withDemo(async ({ seeded, get }) => {
    assert.equal(seeded.recordedTransactions, 6);
    assert.equal(seeded.syntheticTransactions, 6);

    const h = await get('/api/health');
    assert.equal(h.mode, 'recorded');
    assert.deepEqual(h.origins.transactions, { live: 0, recorded: 6, synthetic: 6 });
    assert.deepEqual(h.origins.receipts, { live: 0, recorded: 6, synthetic: 10 });

    const exceptions = (await get('/api/reconciliation?attention=1')).results;
    const statuses = new Set(exceptions.map((r) => r.status));
    for (const s of ['amount_mismatch', 'not_found', 'duplicate_reference']) assert.ok(statuses.has(s), `missing ${s}`);
    assert.ok(exceptions.every((r) => r.origin === 'synthetic'), 'every exception comes from a fault-injection case');

    const o = await get('/api/overview');
    assert.equal(o.kpis.openExceptions, 3);
    assert.deepEqual(o.kpis.confirmedByReceipt, { confirmed: 6, eligible: 8 });
    const xlm = o.volumeOverTime.find((v) => v.asset.symbol === 'XLM');
    assert.equal(xlm.available, true, 'the combined data qualifies for the volume chart');
    assert.ok(xlm.payments >= 8 && xlm.nonEmptyBuckets >= 3);

    const { channels } = await get('/api/channels');
    assert.equal(channels.length, 2);
    assert.ok(channels.every((c) => c.status === 'closed' && c.reconciliation.status === 'session_settled'));

    const { payments } = await get('/api/payments');
    const misreported = payments.find((p) => p.txHash === MISREPORTED);
    assert.equal(misreported.effectiveTier, 'unclassified', 'a mismatched receipt does not confirm the payment');
    assert.equal(misreported.reconciliation.status, 'amount_mismatch');
  });
});
