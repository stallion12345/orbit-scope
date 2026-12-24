// Asset registry. Every asset is keyed by (chain, network, assetId) and carries symbol, decimals,
// issuer (where applicable) and displayName. Lookups throw on unknown assets: decimals are never guessed.
//
// Only Stellar testnet is filled in. Stellar mainnet is kept as a separate, empty list on purpose
// (the project is testnet only). Other chains are future work and are not supported.
import { XLM_SAC_TESTNET, USDC_SAC_TESTNET } from '@stellar/mpp';

export const CHAIN_STELLAR = 'stellar';
export const NETWORK_TESTNET = 'testnet';
export const NETWORK_MAINNET = 'mainnet';

const MAX_DECIMALS = 38;

export class UnknownAssetError extends Error {
  constructor(key) {
    super(`Unknown asset ${formatKey(key)}. Add it to the asset registry; decimals are never guessed.`);
    this.name = 'UnknownAssetError';
    this.key = key;
  }
}

// Stellar testnet. assetId is the asset's Stellar Asset Contract (SAC) ID.
// A SAC ID is derived from the asset code, issuer and network passphrase (test/assets.test.js checks this).
export const STELLAR_TESTNET_ASSETS = [
  {
    chain: CHAIN_STELLAR,
    network: NETWORK_TESTNET,
    assetId: XLM_SAC_TESTNET, // from the @stellar/mpp package export
    symbol: 'XLM',
    decimals: 7,
    issuer: null, // native lumens have no issuer
    displayName: 'Stellar Lumens (testnet)',
  },
  {
    chain: CHAIN_STELLAR,
    network: NETWORK_TESTNET,
    assetId: USDC_SAC_TESTNET, // from the @stellar/mpp package export
    symbol: 'USDC',
    decimals: 7,
    // Issuer verified on 2026-12-24 against Circle's official list of USDC addresses:
    // https://developers.circle.com/stablecoins/usdc-on-test-networks ("Stellar Testnet":
    // USDC-GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5). It matches the Stellar docs:
    // https://developers.stellar.org/docs/build/agentic-payments/x402
    issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    displayName: 'USD Coin (testnet)',
  },
];

// Stellar mainnet: intentionally empty. Mainnet assets must be added here, separately from testnet,
// with their own verified issuer and contract ID. Do not copy testnet entries.
export const STELLAR_MAINNET_ASSETS = [];

// Other chains (EVM, Solana, ...) are future work. Do not add them without verified sources.

function formatKey(key) {
  if (!key || typeof key !== 'object') return String(key);
  return `${key.chain}:${key.network}:${key.assetId}`;
}

function keyString({ chain, network, assetId }) {
  for (const [name, v] of Object.entries({ chain, network, assetId })) {
    if (typeof v !== 'string' || v.trim() === '' || v !== v.trim()) {
      throw new TypeError(`asset key field "${name}" must be a non-empty string without surrounding whitespace, got ${JSON.stringify(v)}`);
    }
  }
  return `${chain}\u0000${network}\u0000${assetId}`;
}

function validateEntry(entry) {
  if (!entry || typeof entry !== 'object') throw new TypeError('asset entry must be an object');
  keyString(entry);
  const { symbol, decimals, issuer, displayName } = entry;
  if (typeof symbol !== 'string' || symbol.trim() === '') throw new TypeError(`asset ${formatKey(entry)}: symbol must be a non-empty string`);
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_DECIMALS) {
    throw new RangeError(`asset ${formatKey(entry)}: decimals must be an integer from 0 to ${MAX_DECIMALS}, got ${decimals}`);
  }
  if (issuer !== null && (typeof issuer !== 'string' || issuer.trim() === '')) {
    throw new TypeError(`asset ${formatKey(entry)}: issuer must be a non-empty string or null`);
  }
  if (typeof displayName !== 'string' || displayName.trim() === '') {
    throw new TypeError(`asset ${formatKey(entry)}: displayName must be a non-empty string`);
  }
}

/**
 * Build a registry from asset entries. Duplicate (chain, network, assetId) keys are rejected.
 *
 * @param {Array<{chain:string, network:string, assetId:string, symbol:string, decimals:number, issuer:string|null, displayName:string}>} entries
 */
export function createAssetRegistry(entries) {
  if (!Array.isArray(entries)) throw new TypeError('entries must be an array');
  const byKey = new Map();
  for (const entry of entries) {
    validateEntry(entry);
    const k = keyString(entry);
    if (byKey.has(k)) throw new Error(`duplicate asset ${formatKey(entry)}`);
    byKey.set(k, Object.freeze({ ...entry }));
  }
  return Object.freeze({
    /**
     * Exact lookup by (chain, network, assetId). Throws UnknownAssetError if the asset is not registered.
     * There is no fallback by symbol or by another network.
     */
    lookup(key) {
      const k = keyString(key ?? {});
      const asset = byKey.get(k);
      if (!asset) throw new UnknownAssetError(key);
      return asset;
    },
    /** True if the asset is registered. Throws only on a malformed key. */
    has(key) {
      return byKey.has(keyString(key ?? {}));
    },
    /** All registered assets, optionally filtered by chain and/or network. */
    list({ chain, network } = {}) {
      return [...byKey.values()].filter((a) => (chain === undefined || a.chain === chain) && (network === undefined || a.network === network));
    },
  });
}

export const assetRegistry = createAssetRegistry([...STELLAR_TESTNET_ASSETS, ...STELLAR_MAINNET_ASSETS]);

/** Look up an asset in the default registry. Throws UnknownAssetError for unknown assets. */
export function lookupAsset(key) {
  return assetRegistry.lookup(key);
}
