// x402 facilitator accounts, taken from each facilitator's own GET /supported response and cached in
// config/facilitators.json (see scripts/refresh-facilitators.js). Only Stellar testnet signers are kept.
import { readFileSync } from 'node:fs';

const STELLAR_ACCOUNT = /^G[A-Z2-7]{55}$/;

/**
 * Extract the Stellar testnet signer accounts from a /supported response.
 * Signers are listed under "stellar:*" (wildcard) or "stellar:testnet". The facilitator must also advertise a
 * stellar:testnet kind, otherwise its accounts are not used.
 */
export function parseSupportedResponse(supported, { url, fetchedAt }) {
  if (!supported || typeof supported !== 'object') throw new TypeError('supported response must be an object');
  const kinds = Array.isArray(supported.kinds) ? supported.kinds : [];
  const testnetKinds = kinds.filter((k) => k && k.network === 'stellar:testnet');
  if (testnetKinds.length === 0) throw new Error(`facilitator ${url} does not advertise stellar:testnet`);
  const signers = supported.signers && typeof supported.signers === 'object' ? supported.signers : {};
  const accounts = [...new Set([...(signers['stellar:*'] || []), ...(signers['stellar:testnet'] || [])])];
  if (accounts.length === 0) throw new Error(`facilitator ${url} lists no Stellar signer accounts`);
  for (const a of accounts) if (!STELLAR_ACCOUNT.test(a)) throw new Error(`facilitator ${url}: invalid Stellar account ${a}`);
  return {
    url,
    fetchedAt,
    network: 'stellar:testnet',
    kinds: testnetKinds.map((k) => ({ x402Version: k.x402Version, scheme: k.scheme, extra: k.extra ?? null })),
    accounts: accounts.sort(),
  };
}

/** Load the cached facilitator list. Returns { facilitators: [...], accounts: Set, byAccount: Map }. */
export function loadFacilitators(file = new URL('../config/facilitators.json', import.meta.url)) {
  const { facilitators } = JSON.parse(readFileSync(file, 'utf8'));
  const byAccount = new Map();
  for (const f of facilitators) for (const a of f.accounts) byAccount.set(a, f.url);
  return { facilitators, accounts: new Set(byAccount.keys()), byAccount };
}
