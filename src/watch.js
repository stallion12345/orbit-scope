// What the poller watches. Built from public configuration only (no secrets):
// - merchants: MERCHANT_PUBLIC plus optional comma-separated WATCH_MERCHANTS from the environment
// - assets: registered Stellar testnet assets (src/assets.js)
// - facilitator accounts: config/facilitators.json (from each facilitator's /supported endpoint)
// - known channel wasm hashes: src/config.js
import { assetRegistry, CHAIN_STELLAR, NETWORK_TESTNET } from './assets.js';
import { loadFacilitators } from './facilitators.js';
import { KNOWN_CHANNEL_WASM_HASHES } from './config.js';

const STELLAR_ACCOUNT = /^G[A-Z2-7]{55}$/;

export function parseMerchants(env = process.env) {
  const list = [env.MERCHANT_PUBLIC, ...(env.WATCH_MERCHANTS || '').split(',')].map((s) => (s || '').trim()).filter(Boolean);
  for (const m of list) if (!STELLAR_ACCOUNT.test(m)) throw new Error(`invalid merchant address ${m}`);
  return [...new Set(list)];
}

export function loadWatchConfig({ env = process.env, facilitatorsFile } = {}) {
  const facilitators = loadFacilitators(facilitatorsFile);
  return {
    merchants: parseMerchants(env),
    assets: assetRegistry.list({ chain: CHAIN_STELLAR, network: NETWORK_TESTNET }),
    facilitatorAccounts: facilitators.accounts,
    facilitatorByAccount: facilitators.byAccount,
    knownChannelWasmHashes: new Set(KNOWN_CHANNEL_WASM_HASHES),
  };
}
