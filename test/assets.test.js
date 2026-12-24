import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Asset, Networks } from '@stellar/stellar-sdk';
import { XLM_SAC_TESTNET, USDC_SAC_TESTNET } from '@stellar/mpp';
import {
  lookupAsset,
  assetRegistry,
  createAssetRegistry,
  UnknownAssetError,
  CHAIN_STELLAR,
  NETWORK_TESTNET,
  NETWORK_MAINNET,
  STELLAR_TESTNET_ASSETS,
} from '../src/assets.js';
import { formatAmount } from '../src/amount.js';

const USDC_TESTNET_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const key = (assetId, network = NETWORK_TESTNET, chain = CHAIN_STELLAR) => ({ chain, network, assetId });

test('known asset: testnet XLM SAC', () => {
  const xlm = lookupAsset(key(XLM_SAC_TESTNET));
  assert.equal(xlm.symbol, 'XLM');
  assert.equal(xlm.decimals, 7);
  assert.equal(xlm.issuer, null);
  assert.equal(xlm.displayName, 'Stellar Lumens (testnet)');
  assert.equal(xlm.chain, CHAIN_STELLAR);
  assert.equal(xlm.network, NETWORK_TESTNET);
});

test('known asset: testnet USDC SAC carries the Circle issuer', () => {
  const usdc = lookupAsset(key(USDC_SAC_TESTNET));
  assert.equal(usdc.symbol, 'USDC');
  assert.equal(usdc.decimals, 7);
  assert.equal(usdc.issuer, USDC_TESTNET_ISSUER);
});

test('registry SAC IDs are derived from asset code + issuer on testnet', () => {
  assert.equal(Asset.native().contractId(Networks.TESTNET), XLM_SAC_TESTNET);
  const usdc = lookupAsset(key(USDC_SAC_TESTNET));
  assert.equal(new Asset(usdc.symbol, usdc.issuer).contractId(Networks.TESTNET), usdc.assetId);
});

test('unknown asset throws, never guesses', () => {
  // A syntactically valid but unregistered contract ID
  assert.throws(() => lookupAsset(key('CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM')), UnknownAssetError);
  // Known asset ID but unsupported chain
  assert.throws(() => lookupAsset(key(XLM_SAC_TESTNET, NETWORK_TESTNET, 'ethereum')), UnknownAssetError);
  // Lookup by symbol is not supported
  assert.throws(() => lookupAsset(key('XLM')), UnknownAssetError);
  // Case must match exactly
  assert.throws(() => lookupAsset(key(XLM_SAC_TESTNET.toLowerCase())), UnknownAssetError);
  assert.equal(assetRegistry.has(key('CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM')), false);
});

test('malformed keys are rejected', () => {
  assert.throws(() => lookupAsset(), TypeError);
  assert.throws(() => lookupAsset({ chain: CHAIN_STELLAR, network: NETWORK_TESTNET }), TypeError);
  assert.throws(() => lookupAsset(key(` ${XLM_SAC_TESTNET}`)), TypeError);
  assert.throws(() => lookupAsset(key(XLM_SAC_TESTNET, '')), TypeError);
});

test('same asset ID on a different network is a different (unknown) asset', () => {
  // Mainnet is kept separate and is empty, so a testnet ID does not resolve on mainnet.
  assert.throws(() => lookupAsset(key(XLM_SAC_TESTNET, NETWORK_MAINNET)), UnknownAssetError);
  assert.equal(assetRegistry.list({ network: NETWORK_MAINNET }).length, 0);
  assert.equal(assetRegistry.list({ network: NETWORK_TESTNET }).length, 2);
});

test('same symbol on different networks resolves by key, not by symbol', () => {
  // Fixture registry: the real testnet entries plus a FAKE "USDC" on a fake network with different decimals.
  const fake = {
    chain: CHAIN_STELLAR,
    network: 'fixture-net',
    assetId: 'FIXTURE_USDC_ID',
    symbol: 'USDC',
    decimals: 6,
    issuer: 'FIXTURE_ISSUER',
    displayName: 'Fixture USDC',
  };
  const reg = createAssetRegistry([...STELLAR_TESTNET_ASSETS, fake]);
  const testnetUsdc = reg.lookup(key(USDC_SAC_TESTNET));
  const fixtureUsdc = reg.lookup(key('FIXTURE_USDC_ID', 'fixture-net'));
  assert.equal(testnetUsdc.symbol, fixtureUsdc.symbol);
  assert.equal(testnetUsdc.decimals, 7);
  assert.equal(fixtureUsdc.decimals, 6);
  assert.notEqual(testnetUsdc.issuer, fixtureUsdc.issuer);
  // The testnet ID does not resolve on the fixture network, and vice versa.
  assert.throws(() => reg.lookup(key(USDC_SAC_TESTNET, 'fixture-net')), UnknownAssetError);
  assert.throws(() => reg.lookup(key('FIXTURE_USDC_ID')), UnknownAssetError);
});

test('decimals from the registry drive formatAmount', () => {
  const xlm = lookupAsset(key(XLM_SAC_TESTNET));
  const usdc = lookupAsset(key(USDC_SAC_TESTNET));
  assert.equal(formatAmount(10000000n, xlm.decimals, { symbol: xlm.symbol }), '1.0000000 XLM');
  assert.equal(formatAmount('1234567', usdc.decimals, { symbol: usdc.symbol }), '0.1234567 USDC');
  // Same base units, different decimals, different display: why decimals must come from the asset.
  const reg = createAssetRegistry([{ chain: CHAIN_STELLAR, network: 'fixture-net', assetId: 'SIX', symbol: 'TOK', decimals: 6, issuer: null, displayName: 'Fixture 6dp' }]);
  const six = reg.lookup(key('SIX', 'fixture-net'));
  assert.equal(formatAmount(10000000n, six.decimals, { symbol: six.symbol }), '10.000000 TOK');
});

test('registry rejects duplicates and invalid entries', () => {
  assert.throws(() => createAssetRegistry([...STELLAR_TESTNET_ASSETS, STELLAR_TESTNET_ASSETS[0]]), /duplicate asset/);
  const base = { chain: CHAIN_STELLAR, network: 'fixture-net', assetId: 'X', symbol: 'X', decimals: 7, issuer: null, displayName: 'X' };
  assert.throws(() => createAssetRegistry([{ ...base, decimals: undefined }]), RangeError);
  assert.throws(() => createAssetRegistry([{ ...base, decimals: 7.5 }]), RangeError);
  assert.throws(() => createAssetRegistry([{ ...base, symbol: '' }]), TypeError);
  assert.throws(() => createAssetRegistry([{ ...base, issuer: '' }]), TypeError);
  assert.throws(() => createAssetRegistry([{ ...base, displayName: undefined }]), TypeError);
});

test('registry entries are immutable', () => {
  const xlm = lookupAsset(key(XLM_SAC_TESTNET));
  assert.throws(() => {
    xlm.decimals = 6;
  }, TypeError);
  assert.equal(lookupAsset(key(XLM_SAC_TESTNET)).decimals, 7);
});
