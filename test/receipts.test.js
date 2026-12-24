import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateReceipt, ReceiptValidationError } from '../src/receipts.js';

const MERCHANT = 'GBWYBOKYYCUZB64KUGOKLTMKUV5FYZSTAVP43HZXRHMPBGQIJ3455U6I';
const AGENT = 'GBGJ2AOGHQR6OHV7TIYVD45OYR5UDPCWTJSLT6JGNX45UZLFLX3PNG4F';
const XLM = { chain: 'stellar', network: 'testnet', assetId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC' };
const HASH = '029398dc4dfcfd622d5c48e0e3cdc7e1451a27a5412cf9192850b843716acd04';
const CHANNEL = 'CDH63CA3AZ3APIOWVOTPXAMZN4YX2Q5KZCYJQ4VJSJ7AQPGPRXAFBEC2';
const NOW = Date.parse('2026-12-24T12:00:00.000Z');

const good = (over = {}) => ({
  receiptId: 'mpp-charge:abc', protocol: 'mpp-charge', merchant: MERCHANT, asset: XLM, amount: '1000000',
  reference: HASH, resource: '/paid', reportedAt: '2026-12-24T10:37:38.727Z', ...over,
});
const errorsOf = (body) => {
  try {
    validateReceipt(body, { now: NOW });
    return [];
  } catch (e) {
    assert.ok(e instanceof ReceiptValidationError);
    return e.errors;
  }
};

test('valid receipts pass and are normalised', () => {
  const { receipt, origin } = validateReceipt({ ...good(), payer: AGENT }, { now: NOW });
  assert.equal(origin, 'live');
  assert.deepEqual(Object.keys(receipt), ['receiptId', 'protocol', 'merchant', 'payer', 'asset', 'amount', 'reference', 'resource', 'reportedAt']);
  const session = validateReceipt(good({ protocol: 'mpp-session', reference: CHANNEL, origin: 'synthetic' }), { now: NOW });
  assert.equal(session.origin, 'synthetic');
  validateReceipt(good({ protocol: 'x402' }), { now: NOW });
});

test('field order of the input does not change the normalised receipt', () => {
  const a = validateReceipt(good(), { now: NOW }).receipt;
  const reversed = Object.fromEntries(Object.entries(good()).reverse());
  assert.equal(JSON.stringify(validateReceipt(reversed, { now: NOW }).receipt), JSON.stringify(a));
});

test('amounts must be positive integer base-unit strings', () => {
  for (const amount of ['0', '01', '1.5', '-1', '1e7', '', ' 1', 1000000, null]) {
    assert.ok(errorsOf(good({ amount })).some((e) => e.startsWith('amount')), `amount ${JSON.stringify(amount)}`);
  }
});

test('references depend on protocol', () => {
  assert.ok(errorsOf(good({ reference: HASH.toUpperCase() })).some((e) => e.startsWith('reference')));
  assert.ok(errorsOf(good({ reference: CHANNEL })).some((e) => e.startsWith('reference')));
  assert.ok(errorsOf(good({ protocol: 'mpp-session' })).some((e) => e.includes('channel contract ID')));
});

test('asset must be registered; unknown or extra asset fields rejected', () => {
  assert.ok(errorsOf(good({ asset: { ...XLM, network: 'mainnet' } })).some((e) => e.includes('not registered')));
  assert.ok(errorsOf(good({ asset: { ...XLM, symbol: 'XLM' } })).some((e) => e.startsWith('asset must be')));
  assert.ok(errorsOf(good({ asset: 'XLM' })).length > 0);
});

test('addresses, ids, resource, timestamps, origin and unknown fields are checked', () => {
  assert.ok(errorsOf(good({ merchant: 'GABC' })).some((e) => e.startsWith('merchant')));
  assert.ok(errorsOf(good({ merchant: CHANNEL })).some((e) => e.startsWith('merchant')));
  assert.ok(errorsOf(good({ payer: 'nope' })).some((e) => e.startsWith('payer')));
  assert.ok(errorsOf(good({ receiptId: 'has space' })).some((e) => e.startsWith('receiptId')));
  assert.ok(errorsOf(good({ receiptId: 'x'.repeat(129) })).some((e) => e.startsWith('receiptId')));
  assert.ok(errorsOf(good({ resource: 'paid' })).some((e) => e.startsWith('resource')));
  assert.ok(errorsOf(good({ reportedAt: '24/12/2026' })).some((e) => e.startsWith('reportedAt')));
  assert.ok(errorsOf(good({ reportedAt: '2027-01-01T00:00:00Z' })).some((e) => e.includes('future')));
  assert.ok(errorsOf(good({ origin: 'recorded' })).some((e) => e.startsWith('origin')));
  assert.ok(errorsOf(good({ protocol: 'mpp' })).some((e) => e.startsWith('protocol')));
  assert.ok(errorsOf({ ...good(), extra: 1 }).some((e) => e.includes('unknown field "extra"')));
  assert.throws(() => validateReceipt([], { now: NOW }), ReceiptValidationError);
  assert.throws(() => validateReceipt(null, { now: NOW }), ReceiptValidationError);
});
