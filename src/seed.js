// Load committed, real Stellar Testnet data into the database. No RPC, no keys. Idempotent.
//   docs/spike-raw/      spike transactions and the receipts rebuilt from them      -> origin 'recorded'
//   docs/synthetic-raw/  the npm run traffic run, exported unchanged by             -> origin 'synthetic'
//                        scripts/export-synthetic.js (includes fault-injection receipts)
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateReceipt } from './receipts.js';
import { makeDeriver } from './derive.js';
import { reconcileStore } from './reconcile-run.js';

export const SPIKE_DIR = fileURLToPath(new URL('../docs/spike-raw/', import.meta.url));
export const SYNTHETIC_DIR = fileURLToPath(new URL('../docs/synthetic-raw/', import.meta.url));

/**
 * @param {ReturnType<import('./db.js').openDb>} store
 * @param {{ watch: object, dir?: string, syntheticDir?: string, includeSynthetic?: boolean }} opts
 */
export function seedFixtures(store, { watch, dir = SPIKE_DIR, syntheticDir = SYNTHETIC_DIR, includeSynthetic = true }) {
  const labels = readdirSync(dir).filter((f) => f.endsWith('.rpc.json')).map((f) => f.slice(0, -'.rpc.json'.length)).sort();
  for (const label of labels) {
    const raw = JSON.parse(readFileSync(join(dir, `${label}.rpc.json`), 'utf8'));
    const { hash } = JSON.parse(readFileSync(join(dir, `${label}.analysis.json`), 'utf8'));
    store.insertRawTx({ hash, raw, source: `fixture:docs/spike-raw/${label}.rpc.json`, origin: 'recorded' });
  }

  let synthetic = { transactions: [], receipts: [] };
  if (includeSynthetic && existsSync(join(syntheticDir, 'transactions.json'))) {
    synthetic = {
      transactions: JSON.parse(readFileSync(join(syntheticDir, 'transactions.json'), 'utf8')).transactions,
      receipts: JSON.parse(readFileSync(join(syntheticDir, 'receipts.json'), 'utf8')).receipts,
    };
    for (const t of synthetic.transactions) {
      store.insertRawTx({ hash: t.hash, raw: t.raw, source: 'fixture:docs/synthetic-raw/transactions.json', origin: 'synthetic' });
    }
  }
  makeDeriver(store, watch).deriveAll();

  const outcomes = { created: 0, exists: 0, conflict: 0 };
  const { receipts } = JSON.parse(readFileSync(join(dir, 'recorded-receipts.json'), 'utf8'));
  for (const body of receipts) {
    // Historical receipts: validate against the time they were reported, not "now".
    const { receipt } = validateReceipt({ ...body, origin: 'recorded' }, { allowRecorded: true, now: Date.parse(body.reportedAt) });
    outcomes[store.insertReceipt(receipt, { origin: 'recorded', receivedAt: receipt.reportedAt })]++;
  }
  for (const { receipt: body, receivedAt } of synthetic.receipts) {
    // Keep the original received time: it decides which claim is "first" for duplicate_reference.
    const { receipt } = validateReceipt({ ...body, origin: 'synthetic' }, { now: Date.parse(body.reportedAt) });
    outcomes[store.insertReceipt(receipt, { origin: 'synthetic', receivedAt })]++;
  }

  const recon = reconcileStore(store, { merchants: watch.merchants ?? [] });
  return {
    transactions: labels.length + synthetic.transactions.length,
    recordedTransactions: labels.length,
    syntheticTransactions: synthetic.transactions.length,
    receipts: outcomes,
    reconciliationResults: recon.results.length,
    confirmations: recon.confirmations.length,
  };
}
