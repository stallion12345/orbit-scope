// Run the reconciler against the database and store its results (idempotent: results are replaced).
import { decodeTransaction } from './decode.js';
import { reconcile } from './reconcile.js';
import { assetRegistry, NETWORK_TESTNET } from './assets.js';
import { getLatestLedger } from './rpc.js';
import { ingestHash } from './ingest.js';

/**
 * @param {ReturnType<import('./db.js').openDb>} store
 * @param {{ merchants?: string[], latestLedger?: number|null, latestLedgerSource?: string }} [opts]
 */
export function reconcileStore(store, { merchants = [], latestLedger = null, latestLedgerSource = 'max stored ledger' } = {}) {
  const receipts = store.listReceipts();
  const txs = new Map();
  for (const hash of store.listRawTxHashes()) {
    const row = store.getRawTx(hash);
    txs.set(hash, decodeTransaction(row.raw, hash));
  }
  const payments = new Map(store.listPayments().map((p) => [p.tx_hash, p]));
  const ledger = latestLedger ?? store.maxStoredLedger();
  const out = reconcile({
    receipts,
    txs,
    payments,
    channels: store.listChannels(),
    merchants: new Set([...merchants, ...receipts.map((r) => r.merchant)]),
    latestLedger: { value: ledger, source: latestLedger !== null ? latestLedgerSource : 'max stored ledger (offline)' },
    network: NETWORK_TESTNET,
    isRegisteredAsset: (key) => assetRegistry.has(key),
  });
  store.replaceReconciliation(out);
  return out;
}

/**
 * Online helper: ingest any tx a receipt references that is not stored yet, then reconcile with the real latest ledger.
 * Falls back to offline reconciliation if the RPC is unreachable.
 */
export async function reconcileOnline(store, { merchants = [], deriver, rpc, origin = 'live' } = {}) {
  let latest = null;
  try {
    latest = (await getLatestLedger(rpc)).sequence;
    for (const r of store.listReceipts()) {
      if (r.protocol === 'mpp-session' || store.getRawTx(r.reference)) continue;
      await ingestHash(store, r.reference, { rpc, origin: r.origin === 'synthetic' ? 'synthetic' : origin, onStored: deriver ? (h) => deriver.deriveTx(h) : undefined });
    }
  } catch (e) {
    console.warn(`RPC unavailable (${e.message}); reconciling offline with stored data only`);
  }
  return reconcileStore(store, { merchants, latestLedger: latest, latestLedgerSource: 'rpc getLatestLedger' });
}
