// npm run demo — offline from a clean clone: create the DB, seed recorded fixtures, derive, reconcile, and serve
// the dashboard (/) and JSON API (/api) in mode 'recorded' (no network access).
import { openDb } from '../src/db.js';
import { loadWatchConfig } from '../src/watch.js';
import { seedFixtures } from '../src/seed.js';
import { startApi } from '../src/api.js';

const store = openDb(process.env.ORBITSCOPE_DB || 'data/demo.db');
const watch = loadWatchConfig();
const r = seedFixtures(store, { watch });
console.log(`seeded ${r.recordedTransactions} recorded + ${r.syntheticTransactions} synthetic Stellar Testnet transactions, receipts ${JSON.stringify(r.receipts)}, ${r.confirmations} confirmed payments`);
const { url } = await startApi(store, { merchants: watch.merchants, mode: 'recorded' });
console.log(`OrbitScope dashboard on ${url}/  (Stellar Testnet, recorded data, ledgers ${store.minStoredLedger()} to ${store.maxStoredLedger()})`);
for (const p of ['/api', '/api/health', '/api/payments', '/api/channels', '/api/receipts', '/api/reconciliation/summary']) console.log(`  ${url}${p}`);
console.log('Press Ctrl+C to stop.');
