import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconcile, RECON_VERSION } from '../src/reconcile.js';
import { assetRegistry } from '../src/assets.js';
import { analysisFixture, FIXTURES } from './helpers/fake-rpc.js';

const MERCHANT = 'GBWYBOKYYCUZB64KUGOKLTMKUV5FYZSTAVP43HZXRHMPBGQIJ3455U6I';
const AGENT = 'GBGJ2AOGHQR6OHV7TIYVD45OYR5UDPCWTJSLT6JGNX45UZLFLX3PNG4F';
const SPARE = 'GASOZGJHFK5P53X7DBXGD77UQI25NPTJDJZZYT4TLX6BSS3MMHCX3E7B';
const XLM = { chain: 'stellar', network: 'testnet', assetId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC' };
const USDC = { chain: 'stellar', network: 'testnet', assetId: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA' };
const CHANNEL = 'CDH63CA3AZ3APIOWVOTPXAMZN4YX2Q5KZCYJQ4VJSJ7AQPGPRXAFBEC2';

let seq = 0;
const receipt = (over = {}) => {
  const body = { receiptId: `r${++seq}`, protocol: 'mpp-charge', merchant: MERCHANT, asset: XLM, amount: '1000000', reference: FIXTURES['mpp-charge-pull'], resource: '/paid', reportedAt: '2026-12-24T10:00:00.000Z', ...over };
  return { receipt_id: body.receiptId, received_at: over.receivedAt ?? `2026-12-24T10:00:${String(seq).padStart(2, '0')}.000Z`, origin: 'live', merchant: body.merchant, body };
};
const allTxs = () => new Map(Object.entries(FIXTURES).map(([l, h]) => [h, analysisFixture(l)]));
const payments = new Map([
  [FIXTURES['mpp-charge-pull'], { class: 'transfer', tier: 'unclassified' }],
  [FIXTURES['mpp-charge-push'], { class: 'transfer', tier: 'unclassified' }],
  [FIXTURES['mpp-session-open'], { class: 'mpp_channel_open', tier: 'structural' }],
  [FIXTURES['mpp-session-close'], { class: 'mpp_channel_close', tier: 'structural' }],
  [FIXTURES.x402, { class: 'x402', tier: 'probable' }],
]);
const closedChannel = { contract_id: CHANNEL, status: 'closed', token: XLM.assetId, to_address: MERCHANT, deposit: '10000000', withdrawn: '3000000', refunded: '7000000', open_ledger: 6417205, refund_waiting_period: 5, open_tx: FIXTURES['mpp-session-open'], close_tx: FIXTURES['mpp-session-close'] };

const run = (over = {}) => reconcile({
  receipts: [], txs: allTxs(), payments, channels: [closedChannel], merchants: new Set([MERCHANT]),
  latestLedger: { value: 6417400, source: 'test' }, network: 'testnet', isRegisteredAsset: (k) => assetRegistry.has(k), ...over,
});
const statusOf = (out, id) => out.results.find((r) => r.subjectId === id)?.status;

test('matched mpp-charge receipt confirms the payment', () => {
  const r = receipt();
  const out = run({ receipts: [r] });
  assert.equal(statusOf(out, r.receipt_id), 'matched');
  assert.deepEqual(out.confirmations, [{ txHash: FIXTURES['mpp-charge-pull'], receiptId: r.receipt_id }]);
  const res = out.results.find((x) => x.subjectId === r.receipt_id);
  assert.equal(res.observedAmount, '1000000');
  assert.equal(res.ruleVersion, RECON_VERSION);
  assert.ok(res.evidence.reasons.some((e) => e.includes('upgraded to confirmed')));
});

test('matched x402 receipt also confirms; mpp-session receipts never confirm a tx', () => {
  const r = receipt({ protocol: 'x402', reference: FIXTURES.x402, payer: AGENT });
  const out = run({ receipts: [r] });
  assert.equal(statusOf(out, r.receipt_id), 'matched');
  assert.equal(out.confirmations.length, 1);
});

test('not_found, failed_on_chain', () => {
  const missing = receipt({ reference: 'f'.repeat(64) });
  const failedTxs = allTxs();
  failedTxs.set(FIXTURES['mpp-charge-push'], { ...analysisFixture('mpp-charge-push'), status: 'FAILED' });
  const failed = receipt({ reference: FIXTURES['mpp-charge-push'] });
  const out = run({ receipts: [missing, failed], txs: failedTxs });
  assert.equal(statusOf(out, missing.receipt_id), 'not_found');
  assert.equal(statusOf(out, failed.receipt_id), 'failed_on_chain');
  assert.equal(out.confirmations.length, 0);
});

test('amount_mismatch compares integers exactly', () => {
  const r = receipt({ amount: '1000001' });
  const out = run({ receipts: [r] });
  assert.equal(statusOf(out, r.receipt_id), 'amount_mismatch');
  const res = out.results.find((x) => x.subjectId === r.receipt_id);
  assert.equal(res.expectedAmount, '1000001');
  assert.equal(res.observedAmount, '1000000');
  assert.equal(out.confirmations.length, 0);
});

test('recipient_mismatch, asset_mismatch, payer_mismatch', () => {
  const wrongTo = receipt({ merchant: SPARE });
  const wrongAsset = receipt({ asset: USDC, reference: FIXTURES['mpp-charge-push'] });
  const wrongPayer = receipt({ payer: SPARE, reference: FIXTURES.x402, protocol: 'x402' });
  const out = run({ receipts: [wrongTo, wrongAsset, wrongPayer] });
  assert.equal(statusOf(out, wrongTo.receipt_id), 'recipient_mismatch');
  assert.equal(statusOf(out, wrongAsset.receipt_id), 'asset_mismatch');
  assert.equal(statusOf(out, wrongPayer.receipt_id), 'payer_mismatch');
  assert.equal(out.confirmations.length, 0);
});

test('duplicate_reference: the earliest receipt is evaluated, later claims are flagged', () => {
  const first = receipt({ receivedAt: '2026-12-24T10:00:00.000Z' });
  const second = receipt({ receivedAt: '2026-12-24T11:00:00.000Z' });
  const out = run({ receipts: [second, first] });
  assert.equal(statusOf(out, first.receipt_id), 'matched');
  assert.equal(statusOf(out, second.receipt_id), 'duplicate_reference');
  assert.equal(out.confirmations.length, 1);
  assert.deepEqual(out.results.find((x) => x.subjectId === first.receipt_id).evidence.alsoClaimedBy, [second.receipt_id]);
});

test('unreported: merchant transfers with no receipt; channel txs excluded', () => {
  const out = run({ receipts: [receipt()] });
  const unreported = out.results.filter((r) => r.status === 'unreported' && r.subjectType === 'tx').map((r) => r.subjectId).sort();
  assert.deepEqual(unreported, [FIXTURES['mpp-charge-push'], FIXTURES.x402].sort());
  for (const r of out.results.filter((x) => x.status === 'unreported')) assert.deepEqual(r.asset, XLM);
  // not a watched merchant -> nothing unreported
  const none = run({ merchants: new Set([SPARE]) });
  assert.equal(none.results.filter((r) => r.subjectType === 'tx').length, 0);
});

const session = (amount) => receipt({ protocol: 'mpp-session', reference: CHANNEL, amount });

test('session_settled when reported total equals the withdrawn amount', () => {
  const rs = [session('1000000'), session('1000000'), session('1000000')];
  const out = run({ receipts: rs });
  assert.equal(statusOf(out, CHANNEL), 'session_settled');
  for (const r of rs) assert.equal(statusOf(out, r.receipt_id), 'session_settled');
  const ch = out.results.find((r) => r.subjectId === CHANNEL);
  assert.equal(ch.expectedAmount, '3000000');
  assert.equal(ch.observedAmount, '3000000');
});

test('session_total_mismatch', () => {
  const out = run({ receipts: [session('1000000'), session('1000000')] });
  assert.equal(statusOf(out, CHANNEL), 'session_total_mismatch');
});

test('closed channel with no session receipts is unreported', () => {
  assert.equal(statusOf(run(), CHANNEL), 'unreported');
});

const OPEN_AT = '2026-12-24T10:54:44.000Z';
const openChannel = { ...closedChannel, status: 'open', withdrawn: '0', refunded: '0', close_tx: null, open_at: OPEN_AT };
const at = (seconds) => Date.parse(OPEN_AT) + seconds * 1000;

test('refundable_channel: the contract refund waiting period has elapsed (locked amount reported)', () => {
  const r = run({ channels: [openChannel], latestLedger: { value: 6417211, source: 'test' }, now: at(60) });
  assert.equal(statusOf(r, CHANNEL), 'refundable_channel');
  const ev = r.results.find((x) => x.subjectId === CHANNEL).evidence;
  assert.equal(ev.lockedAmount, '10000000');
  assert.equal(ev.refundable, true);
  assert.equal(ev.ageSeconds, 60);
});

test('session_open inside the waiting period and below the stale threshold', () => {
  const r = run({ channels: [openChannel], latestLedger: { value: 6417209, source: 'test' }, now: at(30) });
  assert.equal(statusOf(r, CHANNEL), 'session_open');
});

test('stale_channel only past the configured age threshold (default 1 hour), and it is labelled as configured', () => {
  const justUnder = run({ channels: [openChannel], latestLedger: { value: 6417211, source: 'test' }, now: at(3600) });
  assert.equal(statusOf(justUnder, CHANNEL), 'refundable_channel');
  const over = run({ channels: [openChannel], latestLedger: { value: 6417211, source: 'test' }, now: at(3601) });
  assert.equal(statusOf(over, CHANNEL), 'stale_channel');
  const ev = over.results.find((x) => x.subjectId === CHANNEL).evidence;
  assert.equal(ev.staleAfterSeconds, 3600);
  assert.equal(ev.staleThresholdIsConfigured, true);
  assert.equal(ev.lockedAmount, '10000000');
  assert.ok(ev.reasons.some((s) => s.includes('configured threshold')));
  assert.ok(ev.reasons.some((s) => s.includes('refund waiting period has also elapsed')));
  // configurable
  const custom = run({ channels: [openChannel], latestLedger: { value: 6417209, source: 'test' }, now: at(120), staleAfterSeconds: 60 });
  assert.equal(statusOf(custom, CHANNEL), 'stale_channel');
  assert.throws(() => run({ staleAfterSeconds: 0 }), RangeError);
});

test('unknown open time or latest ledger: neither threshold is guessed', () => {
  const r = run({ channels: [{ ...openChannel, open_at: null }], latestLedger: { value: null, source: 'test' }, now: at(99999) });
  assert.equal(statusOf(r, CHANNEL), 'session_open');
  const ev = r.results.find((x) => x.subjectId === CHANNEL).evidence;
  assert.ok(ev.reasons.some((s) => s.includes('open time unknown')));
  const closing = run({ channels: [{ ...openChannel, status: 'closing' }], latestLedger: { value: 6417300, source: 'test' }, now: at(10) });
  assert.equal(closing.results.find((x) => x.subjectId === CHANNEL).evidence.channelStatusInferred, true);
});

test('CHANNEL_STALE_AFTER_SECONDS env parsing', async () => {
  const { staleAfterSecondsFromEnv } = await import('../src/reconcile-run.js');
  assert.equal(staleAfterSecondsFromEnv({}), 3600);
  assert.equal(staleAfterSecondsFromEnv({ CHANNEL_STALE_AFTER_SECONDS: '600' }), 600);
  for (const bad of ['0', '-1', '1.5', 'abc']) assert.throws(() => staleAfterSecondsFromEnv({ CHANNEL_STALE_AFTER_SECONDS: bad }), RangeError);
});

test('session receipts for unknown channels or the wrong asset/merchant', () => {
  const unknown = receipt({ protocol: 'mpp-session', reference: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM' });
  const wrongAsset = receipt({ protocol: 'mpp-session', reference: CHANNEL, asset: USDC });
  const wrongMerchant = receipt({ protocol: 'mpp-session', reference: CHANNEL, merchant: SPARE });
  const out = run({ receipts: [unknown, wrongAsset, wrongMerchant] });
  assert.equal(statusOf(out, unknown.receipt_id), 'not_found');
  assert.equal(statusOf(out, wrongAsset.receipt_id), 'asset_mismatch');
  assert.equal(statusOf(out, wrongMerchant.receipt_id), 'recipient_mismatch');
});

test('every result carries evidence and is deterministic', () => {
  const input = { receipts: [receipt(), session('1000000')] };
  const a = run(input);
  const b = run(input);
  assert.deepEqual(a, b);
  for (const r of a.results) {
    assert.ok(r.evidence && Array.isArray(r.evidence.reasons) && r.evidence.reasons.length > 0, r.subjectId);
    assert.ok(r.subjectType && r.status && r.ruleVersion);
  }
});
