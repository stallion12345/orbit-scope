import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STELLAR_TESTNET, STELLAR_PUBNET } from '@stellar/mpp';
import { STELLAR_TESTNET_CAIP2, STELLAR_PUBNET_CAIP2 } from '@x402/stellar';
import { toPackageNetwork, fromPackageNetwork } from '../src/networks.js';

test('our names map to the package names', () => {
  assert.equal(toPackageNetwork('testnet'), 'stellar:testnet');
  assert.equal(toPackageNetwork('mainnet'), 'stellar:pubnet');
});

test('package names map back to ours', () => {
  assert.equal(fromPackageNetwork('stellar:testnet'), 'testnet');
  assert.equal(fromPackageNetwork('stellar:pubnet'), 'mainnet');
});

test('mapping agrees with both packages exported constants', () => {
  assert.equal(toPackageNetwork('testnet'), STELLAR_TESTNET);
  assert.equal(toPackageNetwork('mainnet'), STELLAR_PUBNET);
  assert.equal(toPackageNetwork('testnet'), STELLAR_TESTNET_CAIP2);
  assert.equal(toPackageNetwork('mainnet'), STELLAR_PUBNET_CAIP2);
});

test('round trip', () => {
  for (const n of ['testnet', 'mainnet']) assert.equal(fromPackageNetwork(toPackageNetwork(n)), n);
});

test('unknown names are rejected', () => {
  for (const bad of ['pubnet', 'Testnet', 'stellar:testnet', 'futurenet', '', undefined, null, 'toString', '__proto__']) {
    assert.throws(() => toPackageNetwork(bad), RangeError, `toPackageNetwork(${String(bad)})`);
  }
  for (const bad of ['testnet', 'stellar:mainnet', 'stellar:*', 'stellar:futurenet', '', undefined, 'toString']) {
    assert.throws(() => fromPackageNetwork(bad), RangeError, `fromPackageNetwork(${String(bad)})`);
  }
});
