// Export the synthetic run (npm run traffic) from the local database into committed fixtures, unchanged:
//   docs/synthetic-raw/transactions.json  raw RPC records exactly as ingested (no secrets: envelopes hold public keys
//                                         and signatures only)
//   docs/synthetic-raw/receipts.json      receipts exactly as the demo merchant reported them, with their received time
//                                         (the order matters for duplicate_reference)
// Usage: node scripts/export-synthetic.js [database]   (default data/orbitscope.db)
import { mkdirSync, writeFileSync } from 'node:fs';
import { openDb } from '../src/db.js';

const store = openDb(process.argv[2] || 'data/orbitscope.db');
try {
  const transactions = store.listRawRows().filter((r) => r.origin === 'synthetic').map((r) => {
    const row = store.getRawTx(r.hash);
    return { hash: r.hash, ledger: r.ledger, source: row.source, raw: row.raw };
  });
  const receipts = store.listReceipts().filter((r) => r.origin === 'synthetic').map((r) => ({ receivedAt: r.received_at, receipt: r.body }));
  if (!transactions.length || !receipts.length) throw new Error('no synthetic data in the database; run npm run traffic first');
  const about = 'Real Stellar Testnet data created by npm run traffic on 2026-12-24 (origin synthetic), including fault-injection receipts. Exported unchanged by scripts/export-synthetic.js.';
  mkdirSync('docs/synthetic-raw', { recursive: true });
  writeFileSync('docs/synthetic-raw/transactions.json', JSON.stringify({ _about: about, transactions }, null, 2) + '\n', 'utf8');
  writeFileSync('docs/synthetic-raw/receipts.json', JSON.stringify({ _about: about, receipts }, null, 2) + '\n', 'utf8');
  console.log(`exported ${transactions.length} transactions and ${receipts.length} receipts to docs/synthetic-raw/`);
} finally {
  store.close();
}
