// npm run demo — offline from a clean clone: create the DB, seed recorded fixtures, derive, reconcile, start the API.
// The dashboard is not built yet; the API serves JSON.
import { openDb } from '../src/db.js';
import { loadWatchConfig } from '../src/watch.js';
import { seedFixtures } from '../src/seed.js';
import { startApi } from '../src/api.js';
import { TESTNET_NOTICE } from '../src/views.js';

const store = openDb(process.env.ORBITSCOPE_DB || 'data/demo.db');
const watch = loadWatchConfig();
const r = seedFixtures(store, { watch });
console.log(`seeded ${r.transactions} recorded testnet transactions, receipts ${JSON.stringify(r.receipts)}, ${r.confirmations} confirmed payments`);
const { url } = await startApi(store, { merchants: watch.merchants });
console.log(`OrbitScope API on ${url}  (${TESTNET_NOTICE})`);
for (const p of ['/api/health', '/api/payments', '/api/channels', '/api/receipts', '/api/reconciliation/summary']) console.log(`  ${url}${p}`);
console.log('Press Ctrl+C to stop.');
