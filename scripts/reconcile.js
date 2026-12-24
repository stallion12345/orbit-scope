// npm run reconcile [-- --offline]
// Online (default): ingests any tx a receipt references that is not stored yet, then reconciles with the real
// latest ledger. --offline: reconciles stored data only (latest ledger = highest stored ledger).
import { openDb } from '../src/db.js';
import { loadWatchConfig } from '../src/watch.js';
import { makeDeriver } from '../src/derive.js';
import { reconcileOnline, reconcileStore } from '../src/reconcile-run.js';

const store = openDb();
try {
  const watch = loadWatchConfig();
  const out = process.argv.includes('--offline')
    ? reconcileStore(store, { merchants: watch.merchants })
    : await reconcileOnline(store, { merchants: watch.merchants, deriver: makeDeriver(store, watch) });
  const counts = {};
  for (const r of out.results) counts[`${r.subjectType}:${r.status}`] = (counts[`${r.subjectType}:${r.status}`] || 0) + 1;
  console.log(`${out.results.length} results, ${out.confirmations.length} payments confirmed by receipts`);
  console.log(JSON.stringify(counts, null, 2));
} finally {
  store.close();
}
