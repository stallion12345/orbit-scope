// Static configuration shared by scripts, the ingester and the classifier. Testnet only. No secrets here.

// Wasm hashes of the one-way-channel contract (stellar-experimental/one-way-channel, Apache-2.0) that we treat
// as "known channel code". Source: the official stellar/stellar-mpp-sdk demo output
// (demo/channel-e2e-output.txt). Verified on testnet on 2026-12-24: the code entry exists and
// sha256(code) equals the hash (scripts/spike/inspect-wasm.js).
export const KNOWN_CHANNEL_WASM_HASHES = Object.freeze([
  'f9b7fdf860ce427097226f45f72b336763ca55d46c967076a94eb9682d8c484b',
]);

// Default channel wasm used by the session demo.
export const DEFAULT_CHANNEL_WASM_HASH = KNOWN_CHANNEL_WASM_HASHES[0];
