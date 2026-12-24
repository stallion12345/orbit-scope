// Ingestion: fetch a transaction from the RPC and store the raw record. Deriving happens afterwards (onStored hook).
import { getTransactionRaw } from './rpc.js';

/**
 * @param {ReturnType<import('./db.js').openDb>} store
 * @param {string} hash
 * @param {{ origin?: 'live'|'synthetic', rpc?: object, onStored?: (hash: string) => (void|Promise<void>) }} [opts]
 * @returns {Promise<{ hash: string, status: 'stored'|'not_found', ledger?: number, txStatus?: string }>}
 */
export async function ingestHash(store, hash, { origin = 'live', rpc, onStored } = {}) {
  if (!/^[0-9a-f]{64}$/.test(hash || '')) throw new TypeError(`invalid transaction hash ${JSON.stringify(hash)}`);
  const raw = await getTransactionRaw(hash, rpc);
  if (raw.status === 'NOT_FOUND') return { hash, status: 'not_found' };
  store.insertRawTx({ hash, raw, source: 'rpc:getTransaction', origin });
  if (onStored) await onStored(hash);
  return { hash, status: 'stored', ledger: raw.ledger, txStatus: raw.status };
}

/** Store a record that already came back from getTransactions (no second fetch). */
export async function storeRecord(store, record, { origin = 'live', onStored } = {}) {
  store.insertRawTx({ hash: record.txHash, raw: record, source: 'rpc:getTransactions', origin });
  if (onStored) await onStored(record.txHash);
}
