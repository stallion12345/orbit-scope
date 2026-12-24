// Minimal Stellar RPC JSON-RPC client returning the raw JSON results (we store raw data before deriving anything).
// Methods and limits per https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods :
// - getTransaction(hash)
// - getTransactions(startLedger | cursor, limit 1..200, default 50)
// - getEvents(startLedger inclusive, endLedger exclusive | cursor; max 5 filters, 5 contractIds and 5 topic
//   filters per filter; topic filter = 1-4 base64 ScVal segments, "*" = one segment, trailing "**" = any; limit 1..10000)
// - getHealth (ledgerRetentionWindow, oldestLedger, latestLedger), getLatestLedger, getLedgerEntries
// The testnet URL comes from the @stellar/mpp SOROBAN_RPC_URLS export.
import { STELLAR_TESTNET, SOROBAN_RPC_URLS } from '@stellar/mpp';

export const TESTNET_RPC_URL = SOROBAN_RPC_URLS[STELLAR_TESTNET];

export class RpcError extends Error {
  constructor(method, error) {
    super(`${method}: ${JSON.stringify(error)}`);
    this.name = 'RpcError';
    this.method = method;
    this.rpcError = error;
  }
}

let nextId = 1;

/**
 * @param {string} method
 * @param {object} [params]
 * @param {{ url?: string, fetchImpl?: typeof fetch, retries?: number }} [opts]
 */
export async function rpcCall(method, params, { url = TESTNET_RPC_URL, fetchImpl = fetch, retries = 2 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, ...(params ? { params } : {}) }),
      });
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      if (j.error) throw new RpcError(method, j.error);
      return j.result;
    } catch (e) {
      if (e instanceof RpcError) throw e; // protocol errors are not retried
      lastErr = e;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
  throw lastErr;
}

export const getTransactionRaw = (hash, opts) => rpcCall('getTransaction', { hash }, opts);
export const getTransactionsRaw = (params, opts) => rpcCall('getTransactions', params, opts);
export const getEventsRaw = (params, opts) => rpcCall('getEvents', params, opts);
export const getHealth = (opts) => rpcCall('getHealth', undefined, opts);
export const getLatestLedger = (opts) => rpcCall('getLatestLedger', undefined, opts);
export const getLedgerEntriesRaw = (keys, opts) => rpcCall('getLedgerEntries', { keys }, opts);
