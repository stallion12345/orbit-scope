// Re-derive every stored raw transaction (idempotent) and print the classification table.
// Usage: npm run derive [-- --json]
import { openDb } from '../src/db.js';
import { makeDeriver } from '../src/derive.js';
import { loadWatchConfig } from '../src/watch.js';
import { assetRegistry } from '../src/assets.js';
import { formatAmount } from '../src/amount.js';

const store = openDb();
try {
  const n = makeDeriver(store, loadWatchConfig()).deriveAll();
  const payments = store.listPayments();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ payments, channels: store.listChannels() }, null, 2));
  } else {
    console.log(`derived ${n} raw transactions`);
    for (const p of payments) {
      const asset = p.asset_id ? assetRegistry.lookup({ chain: p.asset_chain, network: p.asset_network, assetId: p.asset_id }) : null;
      const amount = asset && p.amount ? formatAmount(p.amount, asset.decimals, { symbol: asset.symbol }) : '-';
      console.log(`${p.tx_hash.slice(0, 10)}… ledger ${p.ledger}  ${p.class.padEnd(17)} ${p.tier.padEnd(12)} ${amount.padEnd(20)} origin=${p.origin}`);
      for (const e of p.evidence) console.log(`    - ${e}`);
    }
    for (const c of store.listChannels()) {
      console.log(`channel ${c.contract_id} status=${c.status} deposit=${c.deposit} withdrawn=${c.withdrawn} refunded=${c.refunded} open=${c.open_tx?.slice(0, 10)}… close=${c.close_tx?.slice(0, 10) ?? '-'}…`);
    }
  }
} finally {
  store.close();
}
