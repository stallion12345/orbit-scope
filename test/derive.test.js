import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { makeDeriver } from '../src/derive.js';
import { KNOWN_CHANNEL_WASM_HASHES } from '../src/config.js';
import { FIXTURES, rawFixture } from './helpers/fake-rpc.js';

const CHANNEL = 'CDH63CA3AZ3APIOWVOTPXAMZN4YX2Q5KZCYJQ4VJSJ7AQPGPRXAFBEC2';
const watch = {
  facilitatorAccounts: new Set(['GC5OLUZ4WANPN6VT7YGTK2SRMZG762KOVKJXHWIO4K57UBASO2FMNRET', 'GC6CSXBV4C6RL3HEDTW57KXYXSSXKAWKGYDEOSATXM3XNKXSR2VRYN3K']),
  knownChannelWasmHashes: new Set(KNOWN_CHANNEL_WASM_HASHES),
};
const load = (store, labels) => {
  for (const l of labels) store.insertRawTx({ hash: FIXTURES[l], raw: rawFixture(l), source: 'fixture' });
};
const strip = (rows) => rows.map(({ derived_at, ...r }) => r);
const ALL = Object.keys(FIXTURES);

test('derive all five fixtures: payments and channel state', () => {
  const store = openDb(':memory:');
  load(store, ALL);
  makeDeriver(store, watch).deriveAll();
  const byHash = Object.fromEntries(store.listPayments().map((p) => [p.tx_hash, p]));
  assert.equal(byHash[FIXTURES['mpp-charge-pull']].class, 'transfer');
  assert.equal(byHash[FIXTURES['mpp-charge-push']].class, 'transfer');
  assert.equal(byHash[FIXTURES['mpp-session-open']].class, 'mpp_channel_open');
  assert.equal(byHash[FIXTURES['mpp-session-close']].class, 'mpp_channel_close');
  assert.equal(byHash[FIXTURES.x402].class, 'x402');
  assert.equal(byHash[FIXTURES.x402].tier, 'probable');
  assert.equal(byHash[FIXTURES.x402].amount, '1000000');

  const ch = store.getChannel(CHANNEL);
  assert.equal(ch.status, 'closed');
  assert.equal(ch.open_tx, FIXTURES['mpp-session-open']);
  assert.equal(ch.close_tx, FIXTURES['mpp-session-close']);
  assert.equal(ch.wasm_hash, KNOWN_CHANNEL_WASM_HASHES[0]);
  assert.equal(ch.deposit, '10000000');
  assert.equal(ch.withdrawn, '3000000');
  assert.equal(ch.refunded, '7000000');
  assert.equal(ch.refund_waiting_period, 5);
  assert.equal(ch.close_effective_ledger, 6417207);
});

test('derivation is idempotent', () => {
  const store = openDb(':memory:');
  load(store, ALL);
  const d = makeDeriver(store, watch);
  d.deriveAll();
  const first = { p: strip(store.listPayments()), c: strip(store.listChannels()) };
  d.deriveAll();
  d.deriveAll();
  assert.deepEqual({ p: strip(store.listPayments()), c: strip(store.listChannels()) }, first);
  assert.equal(store.listPayments().length, 5);
  assert.equal(store.listChannels().length, 1);
});

test('order independence: close ingested before its open', () => {
  const store = openDb(':memory:');
  const d = makeDeriver(store, watch);
  load(store, ['mpp-session-close']);
  d.deriveTx(FIXTURES['mpp-session-close']);
  assert.equal(store.getPayment(FIXTURES['mpp-session-close']).class, 'other', 'unknown channel at first');
  load(store, ['mpp-session-open']);
  d.deriveTx(FIXTURES['mpp-session-open']);
  assert.equal(store.getPayment(FIXTURES['mpp-session-close']).class, 'mpp_channel_close');
  assert.equal(store.getChannel(CHANNEL).status, 'closed');
});
