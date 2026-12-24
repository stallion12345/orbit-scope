import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatAmount, parseBaseUnits } from '../src/amount.js';

const XLM = 7;

test('zero', () => {
  assert.equal(formatAmount(0n, XLM), '0.0000000');
  assert.equal(formatAmount('0', XLM, { symbol: 'XLM' }), '0.0000000 XLM');
  assert.equal(formatAmount(0n, XLM, { trim: true }), '0.00');
});

test('1 stroop', () => {
  assert.equal(formatAmount(1n, XLM, { symbol: 'XLM' }), '0.0000001 XLM');
  // trimming never hides a non-zero digit
  assert.equal(formatAmount('1', XLM, { trim: true }), '0.0000001');
});

test('example from the requirements: 10000000 -> 1.0000000 XLM', () => {
  assert.equal(formatAmount(10000000n, XLM, { symbol: 'XLM' }), '1.0000000 XLM');
  assert.equal(formatAmount('10000000', XLM, { symbol: 'XLM' }), '1.0000000 XLM');
});

test('large values beyond Number precision', () => {
  // 2^53 + 1 cannot be represented exactly as a JS number
  assert.equal(formatAmount(9007199254740993n, XLM), '900719925.4740993');
  // i128 maximum, the largest SEP-41 token amount
  assert.equal(formatAmount('170141183460469231731687303715884105727', XLM), '17014118346046923173168730371588.4105727');
  // 100 billion XLM
  assert.equal(formatAmount(1000000000000000000n, XLM, { symbol: 'XLM' }), '100000000000.0000000 XLM');
});

test('trailing zeros', () => {
  assert.equal(formatAmount(15000000n, XLM), '1.5000000');
  assert.equal(formatAmount(15000000n, XLM, { trim: true }), '1.50');
  assert.equal(formatAmount(15000000n, XLM, { trim: true, minFractionDigits: 0 }), '1.5');
  assert.equal(formatAmount(10000000n, XLM, { trim: true, minFractionDigits: 0 }), '1');
  assert.equal(formatAmount(12345670n, XLM, { trim: true }), '1.234567');
  assert.equal(formatAmount(1000000n, XLM, { trim: true, symbol: 'USDC' }), '0.10 USDC');
});

test('decimals 0 and leading zeros in string input', () => {
  assert.equal(formatAmount(42n, 0), '42');
  assert.equal(formatAmount('0005', XLM), '0.0000005');
});

test('negative input is rejected', () => {
  assert.throws(() => formatAmount(-1n, XLM), RangeError);
  assert.throws(() => formatAmount('-1', XLM), TypeError);
});

test('invalid input is rejected', () => {
  for (const bad of [1.5, 10000000, NaN, Infinity, '1.5', '1e7', '', ' 1', '1 ', '+1', '0x10', 'abc', null, undefined, {}, []]) {
    assert.throws(() => formatAmount(bad, XLM), TypeError, `expected rejection for ${String(bad)}`);
  }
});

test('invalid decimals are rejected', () => {
  for (const bad of [-1, 1.5, 39, NaN, '7', undefined]) {
    assert.throws(() => formatAmount(1n, bad), RangeError, `expected rejection for decimals ${String(bad)}`);
  }
});

test('invalid options are rejected', () => {
  assert.throws(() => formatAmount(1n, XLM, { symbol: '' }), TypeError);
  assert.throws(() => formatAmount(1n, XLM, { trim: true, minFractionDigits: -1 }), RangeError);
});

test('parseBaseUnits returns a BigInt', () => {
  assert.equal(parseBaseUnits('10000000'), 10000000n);
  assert.equal(parseBaseUnits(5n), 5n);
});

test('xlmToStroops parses decimal XLM strings exactly', async () => {
  const { xlmToStroops } = await import('../src/xlm.js');
  assert.equal(xlmToStroops('1'), 10000000n);
  assert.equal(xlmToStroops('0.1'), 1000000n);
  assert.equal(xlmToStroops('10002.5982774'), 100025982774n);
  assert.equal(xlmToStroops('0.0000001'), 1n);
  for (const bad of ['-1', '1.00000001', '1e3', '', 'abc', 1, null]) assert.throws(() => xlmToStroops(bad), RangeError, String(bad));
});
