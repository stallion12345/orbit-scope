// npm run explain -- <transaction-hash> [--json] [--db <file>]
// Explains one stored transaction in plain words. Read-only: it never creates or changes a database file.
// Where it looks (first match wins), unless --db is given:
//   1. ORBITSCOPE_DB, or data/orbitscope.db  (where `npm run ingest` stores live transactions)
//   2. data/demo.db                          (written by `npm start`)
//   3. the committed demo fixtures, seeded into memory (works offline from a clean clone; same data as `npm start`)
// Exit codes: 0 found, 1 not in the local database, 2 usage error.
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { openDb, openDbReadOnly } from '../src/db.js';
import { loadWatchConfig } from '../src/watch.js';
import { seedFixtures } from '../src/seed.js';
import { HASH, explainTransaction, formatExplanation, notFoundResult, formatNotFound } from '../src/explain.js';

const USAGE = 'usage: npm run explain -- <transaction-hash> [--json] [--db <file>]\n  <transaction-hash> is 64 lowercase hex characters (a Stellar testnet transaction hash)';
const fail = (msg) => { console.error(`${msg}\n${USAGE}`); process.exit(2); };

let parsed;
try {
  parsed = parseArgs({ allowPositionals: true, options: { json: { type: 'boolean', default: false }, db: { type: 'string' } } });
} catch (e) {
  fail(e.message);
}
const { values, positionals } = parsed;
if (positionals.length !== 1) fail('expected exactly one transaction hash');
const hash = positionals[0].trim().toLowerCase();
if (!HASH.test(hash)) fail(`not a transaction hash: ${JSON.stringify(positionals[0])}`);

const FIXTURES = 'demo fixtures (in memory, nothing written)';
const sources = [];
if (values.db) {
  if (values.db !== ':memory:' && !existsSync(values.db)) fail(`database file not found: ${values.db}`);
  sources.push({ label: values.db, open: () => (values.db === ':memory:' ? openDb(':memory:') : openDbReadOnly(values.db)) });
} else {
  const files = [...new Set([process.env.ORBITSCOPE_DB || 'data/orbitscope.db', 'data/demo.db'])].filter((f) => existsSync(f));
  for (const f of files) sources.push({ label: f, open: () => openDbReadOnly(f) });
  sources.push({
    label: FIXTURES,
    open: () => {
      const store = openDb(':memory:');
      seedFixtures(store, { watch: loadWatchConfig() }); // the same call scripts/demo.js makes
      return store;
    },
  });
}

const searched = [];
let result = null;
for (const s of sources) {
  let store;
  try {
    store = s.open();
    result = explainTransaction(store, hash);
    searched.push(s.label);
    if (result) result.database = s.label;
  } catch (e) {
    searched.push(`${s.label} (could not be read: ${e.message})`);
  } finally {
    store?.close();
  }
  if (result) break;
}

if (!result) result = notFoundResult(hash, searched);
console.log(values.json ? JSON.stringify(result, null, 2) : (result.found ? formatExplanation(result) : formatNotFound(result)));
process.exitCode = result.found ? 0 : 1;
