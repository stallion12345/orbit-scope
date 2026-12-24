// Mapping between OrbitScope network names ("testnet" | "mainnet", used as keys in the asset registry)
// and the CAIP-2 names the payment packages use ("stellar:testnet" | "stellar:pubnet").
// The package names are taken from the @stellar/mpp exports; @x402/stellar exports the same strings
// (test/networks.test.js checks both).
import { STELLAR_TESTNET, STELLAR_PUBNET } from '@stellar/mpp';
import { NETWORK_TESTNET, NETWORK_MAINNET } from './assets.js';

const TO_PACKAGE = Object.freeze({
  [NETWORK_TESTNET]: STELLAR_TESTNET,
  [NETWORK_MAINNET]: STELLAR_PUBNET,
});
const FROM_PACKAGE = Object.freeze(Object.fromEntries(Object.entries(TO_PACKAGE).map(([ours, theirs]) => [theirs, ours])));

/** "testnet" -> "stellar:testnet", "mainnet" -> "stellar:pubnet". Throws on anything else. */
export function toPackageNetwork(network) {
  if (!Object.hasOwn(TO_PACKAGE, network)) throw new RangeError(`unknown network ${JSON.stringify(network)}; expected "testnet" or "mainnet"`);
  return TO_PACKAGE[network];
}

/** "stellar:testnet" -> "testnet", "stellar:pubnet" -> "mainnet". Throws on anything else (including "stellar:*"). */
export function fromPackageNetwork(packageNetwork) {
  if (!Object.hasOwn(FROM_PACKAGE, packageNetwork)) {
    throw new RangeError(`unknown package network ${JSON.stringify(packageNetwork)}; expected "stellar:testnet" or "stellar:pubnet"`);
  }
  return FROM_PACKAGE[packageNetwork];
}
