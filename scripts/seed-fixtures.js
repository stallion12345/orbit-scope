// npm run seed:fixtures — offline: loads docs/spike-raw/ into the DB (origin 'recorded'), derives and reconciles.
import { openDb } from '../src/db.js';
import { loadWatchConfig } from '../src/watch.js';
import { seedFixtures } from '../src/seed.js';

const store = openDb();
try {
  const r = seedFixtures(store, { watch: loadWatchConfig() });
  console.log(`seeded ${r.transactions} recorded transactions; receipts ${JSON.stringify(r.receipts)}; ${r.reconciliationResults} reconciliation results; ${r.confirmations} confirmed payments`);
} finally {
  store.close();
}
