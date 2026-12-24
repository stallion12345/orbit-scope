// Load the committed, real historical testnet data in docs/spike-raw/ into the database with origin 'recorded'.
// No RPC, no keys. Idempotent.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateReceipt } from './receipts.js';
import { makeDeriver } from './derive.js';
import { reconcileStore } from './reconcile-run.js';

export const SPIKE_DIR = fileURLToPath(new URL('../docs/spike-raw/', import.meta.url));

/**
 * @param {ReturnType<import('./db.js').openDb>} store
 * @param {{ watch: object, dir?: string }} opts
 */
export function seedFixtures(store, { watch, dir = SPIKE_DIR }) {
  const labels = readdirSync(dir).filter((f) => f.endsWith('.rpc.json')).map((f) => f.slice(0, -'.rpc.json'.length)).sort();
  for (const label of labels) {
    const raw = JSON.parse(readFileSync(join(dir, `${label}.rpc.json`), 'utf8'));
    const { hash } = JSON.parse(readFileSync(join(dir, `${label}.analysis.json`), 'utf8'));
    store.insertRawTx({ hash, raw, source: `fixture:docs/spike-raw/${label}.rpc.json`, origin: 'recorded' });
  }
  makeDeriver(store, watch).deriveAll();

  const { receipts } = JSON.parse(readFileSync(join(dir, 'recorded-receipts.json'), 'utf8'));
  const outcomes = { created: 0, exists: 0, conflict: 0 };
  for (const body of receipts) {
    // Recorded receipts are historical: validate against the time they were reported, not "now".
    const { receipt } = validateReceipt({ ...body, origin: 'recorded' }, { allowRecorded: true, now: Date.parse(body.reportedAt) });
    outcomes[store.insertReceipt(receipt, { origin: 'recorded', receivedAt: receipt.reportedAt })]++;
  }
  const recon = reconcileStore(store, { merchants: watch.merchants ?? [] });
  return { transactions: labels.length, receipts: outcomes, reconciliationResults: recon.results.length, confirmations: recon.confirmations.length };
}
