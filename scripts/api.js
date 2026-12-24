// npm run api — serve the API over the live database (data/orbitscope.db, or ORBITSCOPE_DB). No seeding.
import { openDb } from '../src/db.js';
import { loadWatchConfig } from '../src/watch.js';
import { startApi } from '../src/api.js';
import { TESTNET_NOTICE } from '../src/views.js';

const store = openDb();
const { url } = await startApi(store, { merchants: loadWatchConfig().merchants });
console.log(`OrbitScope API on ${url}  (${TESTNET_NOTICE}). Press Ctrl+C to stop.`);
