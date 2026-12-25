// npm run seed:fixtures — offline: loads docs/spike-raw/ (origin 'recorded') and docs/synthetic-raw/ (origin
// 'synthetic') into the DB, derives and reconciles. No RPC, no keys.
import { openDb } from '../src/db.js';
import { loadWatchConfig } from '../src/watch.js';
import { seedFixtures } from '../src/seed.js';

const store = openDb();
try {
  const r = seedFixtures(store, { watch: loadWatchConfig() });
  console.log(`seeded ${r.recordedTransactions} recorded + ${r.syntheticTransactions} synthetic transactions; receipts ${JSON.stringify(r.receipts)}; ${r.reconciliationResults} reconciliation results; ${r.confirmations} confirmed payments`);
} finally {
  store.close();
}
