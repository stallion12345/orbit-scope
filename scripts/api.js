// npm run api — serve the dashboard and API over the live database (data/orbitscope.db, or ORBITSCOPE_DB) in mode
// 'live': the Network card asks the Stellar RPC for the latest ledger and protocol version. No seeding.
import { openDb } from '../src/db.js';
import { loadWatchConfig } from '../src/watch.js';
import { startApi } from '../src/api.js';

const store = openDb();
const { url } = await startApi(store, { merchants: loadWatchConfig().merchants, mode: 'live' });
console.log(`OrbitScope dashboard on ${url}/  (Stellar Testnet, live mode). Press Ctrl+C to stop.`);
