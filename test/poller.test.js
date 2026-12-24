import { test } from 'node:test';
import assert from 'node:assert/strict';
import { XLM_SAC_TESTNET, USDC_SAC_TESTNET } from '@stellar/mpp';
import { openDb } from '../src/db.js';
import { pollRange, buildEventRequests, RetentionError } from '../src/poller.js';
import { ingestHash } from '../src/ingest.js';
import { assetRegistry } from '../src/assets.js';
import { KNOWN_CHANNEL_WASM_HASHES } from '../src/config.js';
import { makeFakeRpc, FIXTURES } from './helpers/fake-rpc.js';

const MERCHANT = 'GBWYBOKYYCUZB64KUGOKLTMKUV5FYZSTAVP43HZXRHMPBGQIJ3455U6I';
const SPARE = 'GASOZGJHFK5P53X7DBXGD77UQI25NPTJDJZZYT4TLX6BSS3MMHCX3E7B';
const FACILITATORS = ['GC5OLUZ4WANPN6VT7YGTK2SRMZG762KOVKJXHWIO4K57UBASO2FMNRET', 'GC6CSXBV4C6RL3HEDTW57KXYXSSXKAWKGYDEOSATXM3XNKXSR2VRYN3K'];
const CHANNEL = 'CDH63CA3AZ3APIOWVOTPXAMZN4YX2Q5KZCYJQ4VJSJ7AQPGPRXAFBEC2';

const watch = (over = {}) => ({
  merchants: [MERCHANT],
  assets: assetRegistry.list({ chain: 'stellar', network: 'testnet' }),
  facilitatorAccounts: new Set(FACILITATORS),
  knownChannelWasmHashes: new Set(KNOWN_CHANNEL_WASM_HASHES),
  ...over,
});
// 400 ledgers is above FACILITATOR_SCAN_MAX_LEDGERS, so these tests force the scan on explicitly.
const range = { startLedger: 6417000, endLedger: 6417400, scanFacilitators: true };

test('poller finds all five spike transactions and stores raw records', async () => {
  const store = openDb(':memory:');
  const { fetchImpl } = makeFakeRpc();
  const stats = await pollRange(store, { ...range, watch: watch(), rpc: { fetchImpl } });
  assert.deepEqual(new Set(store.listRawTxHashes()), new Set(Object.values(FIXTURES)));
  assert.equal(stats.stored, 5);
  assert.deepEqual(stats.newChannels, [CHANNEL]);
  // pull, push, x402 and the channel close (withdraw to merchant) all emit a SAC transfer to the merchant;
  // x402 is also found by the facilitator scan, the close also through the channel's own events
  assert.equal(stats.reasons.sac_transfer_to_merchant, 4);
  assert.equal(stats.reasons.facilitator_source_or_fee_source, 1);
  assert.equal(stats.reasons.known_channel_deploy, 1);
  assert.ok(stats.reasons.known_channel_event >= 1, 'close tx found through the newly discovered channel');
  // raw JSON stored unchanged
  assert.equal(store.getRawTx(FIXTURES.x402).raw.envelopeXdr.length > 0, true);
  assert.equal(store.getRawTx(FIXTURES.x402).source, 'rpc:getTransactions');
});

test('re-running the poller is idempotent', async () => {
  const store = openDb(':memory:');
  const { fetchImpl } = makeFakeRpc();
  await pollRange(store, { ...range, watch: watch(), rpc: { fetchImpl } });
  const second = await pollRange(store, { ...range, watch: watch(), rpc: { fetchImpl } });
  assert.equal(store.countRawTx(), 5);
  assert.equal(second.stored, 0);
  assert.equal(second.alreadyStored, 5);
});

test('other merchant and no facilitators: only the channel transactions are stored', async () => {
  const store = openDb(':memory:');
  const { fetchImpl } = makeFakeRpc();
  await pollRange(store, { ...range, watch: watch({ merchants: [SPARE], facilitatorAccounts: new Set() }), rpc: { fetchImpl } });
  assert.deepEqual(new Set(store.listRawTxHashes()), new Set([FIXTURES['mpp-session-open'], FIXTURES['mpp-session-close']]));
});

test('an "open" event from an unknown wasm is not trusted', async () => {
  const store = openDb(':memory:');
  const { fetchImpl } = makeFakeRpc();
  const stats = await pollRange(store, { ...range, watch: watch({ merchants: [SPARE], facilitatorAccounts: new Set(), knownChannelWasmHashes: new Set() }), rpc: { fetchImpl } });
  assert.equal(store.countRawTx(), 0);
  assert.equal(stats.unknownOpens, 1);
});

test('facilitator scan alone finds x402 even for a merchant we do not watch', async () => {
  const store = openDb(':memory:');
  const { fetchImpl } = makeFakeRpc();
  await pollRange(store, { ...range, watch: watch({ merchants: [SPARE], knownChannelWasmHashes: new Set() }), rpc: { fetchImpl } });
  assert.deepEqual(store.listRawTxHashes(), [FIXTURES.x402]);
});

test('ranges outside the retention window are refused', async () => {
  const store = openDb(':memory:');
  const { fetchImpl } = makeFakeRpc({ oldestLedger: 6417100 });
  await assert.rejects(pollRange(store, { ...range, watch: watch(), rpc: { fetchImpl } }), RetentionError);
});

test('synthetic origin is applied and survives a later live pass', async () => {
  const store = openDb(':memory:');
  const { fetchImpl } = makeFakeRpc();
  await pollRange(store, { ...range, watch: watch(), rpc: { fetchImpl }, origin: 'synthetic' });
  await pollRange(store, { ...range, watch: watch(), rpc: { fetchImpl }, origin: 'live' });
  assert.equal(store.getRawTx(FIXTURES['mpp-charge-pull']).origin, 'synthetic');
});

test('ingestHash stores one tx and reports unknown hashes as not_found', async () => {
  const store = openDb(':memory:');
  const { fetchImpl } = makeFakeRpc();
  const seen = [];
  const ok = await ingestHash(store, FIXTURES['mpp-charge-push'], { rpc: { fetchImpl }, onStored: (h) => seen.push(h) });
  assert.equal(ok.status, 'stored');
  assert.deepEqual(seen, [FIXTURES['mpp-charge-push']]);
  const missing = await ingestHash(store, 'f'.repeat(64), { rpc: { fetchImpl } });
  assert.equal(missing.status, 'not_found');
  assert.equal(store.countRawTx(), 1);
  await assert.rejects(ingestHash(store, 'not-a-hash', { rpc: { fetchImpl } }), TypeError);
});

test('event filter groups respect the RPC limits', () => {
  const merchants = Array.from({ length: 7 }, (_, i) => (i === 0 ? MERCHANT : SPARE));
  const channels = Array.from({ length: 12 }, () => CHANNEL);
  const groups = buildEventRequests({ assets: [{ assetId: XLM_SAC_TESTNET }, { assetId: USDC_SAC_TESTNET }], merchants, channels });
  for (const g of groups) {
    assert.ok(g.length <= 5, 'max 5 filters per request');
    for (const f of g) {
      assert.ok(!f.contractIds || f.contractIds.length <= 5, 'max 5 contractIds per filter');
      assert.ok(!f.topics || f.topics.length <= 5, 'max 5 topic filters per filter');
      for (const t of f.topics || []) assert.ok(t.filter((s) => s !== '**').length <= 4, 'max 4 segments');
    }
  }
  const all = groups.flat();
  assert.equal(all.filter((f) => f.topics && f.contractIds).length, 2, '7 merchants -> 2 transfer filters');
  assert.equal(all.filter((f) => !f.topics && f.contractIds).length, 3, '12 channels -> 3 channel filters');
});

test('facilitator scan is automatic: off for large ranges, on for small ones', async () => {
  const { shouldScanFacilitators, FACILITATOR_SCAN_MAX_LEDGERS } = await import('../src/poller.js');
  assert.equal(shouldScanFacilitators('auto', 100, 100 + FACILITATOR_SCAN_MAX_LEDGERS), true);
  assert.equal(shouldScanFacilitators('auto', 100, 101 + FACILITATOR_SCAN_MAX_LEDGERS), false);
  assert.equal(shouldScanFacilitators(true, 1, 1000000), true);
  assert.equal(shouldScanFacilitators(false, 1, 2), false);
  assert.throws(() => shouldScanFacilitators('yes', 1, 2), RangeError);

  // 400-ledger range in auto mode: no getTransactions scan, so x402 is found only via the merchant transfer filter
  const store = openDb(':memory:');
  const { fetchImpl, calls } = makeFakeRpc();
  const stats = await pollRange(store, { startLedger: 6417000, endLedger: 6417400, watch: watch({ merchants: [SPARE] }), rpc: { fetchImpl } });
  assert.equal(stats.facilitatorScan, false);
  assert.equal(calls.includes('getTransactions'), false);
  assert.equal(store.getRawTx(FIXTURES.x402), undefined);

  // a small window in auto mode scans
  const small = await pollRange(openDb(':memory:'), { startLedger: 6417300, endLedger: 6417400, watch: watch({ merchants: [SPARE] }), rpc: { fetchImpl } });
  assert.equal(small.facilitatorScan, true);
  assert.equal(small.reasons.facilitator_source_or_fee_source, 1);
});
