// Ingestion CLI (Stellar testnet only).
//   npm run ingest -- --hash <txhash> [--origin synthetic]     fetch one tx from RPC and store it
//   npm run ingest -- --from <ledger> [--to <ledger>]          backfill a ledger range (end exclusive), then exit
//   npm run ingest -- --once                                    one pass from the saved cursor to the chain tip
//   npm run ingest -- --poll [--interval 5]                     keep polling from the saved cursor
// Raw records are stored first; derived rows (payments, channels) are recomputed after each stored tx.
import { parseArgs } from 'node:util';
import { openDb } from '../src/db.js';
import { ingestHash } from '../src/ingest.js';
import { pollRange } from '../src/poller.js';
import { loadWatchConfig } from '../src/watch.js';
import { getLatestLedger } from '../src/rpc.js';
import { makeDeriver } from '../src/derive.js';

const { values } = parseArgs({
  options: {
    hash: { type: 'string' },
    origin: { type: 'string', default: 'live' },
    from: { type: 'string' },
    to: { type: 'string' },
    once: { type: 'boolean', default: false },
    poll: { type: 'boolean', default: false },
    interval: { type: 'string', default: '5' },
    window: { type: 'string', default: '500' },
    'no-facilitator-scan': { type: 'boolean', default: false },
  },
});

const CURSOR = 'poll:nextLedger';
const int = (name, v) => {
  if (!/^[0-9]+$/.test(v)) throw new Error(`--${name} must be a positive integer`);
  return Number(v);
};

const store = openDb();
const watch = loadWatchConfig();
const derive = makeDeriver(store, watch);
const onStored = (hash) => derive.deriveTx(hash);

try {
  if (values.hash) {
    const r = await ingestHash(store, values.hash.trim(), { origin: values.origin, onStored });
    console.log(JSON.stringify(r));
    if (r.status === 'stored') console.log(JSON.stringify(store.getPayment(values.hash.trim()), null, 2));
  } else if (values.from || values.once || values.poll) {
    if (watch.merchants.length === 0) console.warn('warning: no MERCHANT_PUBLIC / WATCH_MERCHANTS set; merchant transfers will not be watched');
    const windowSize = int('window', values.window);
    let next = values.from ? int('from', values.from) : Number(store.getCursor(CURSOR) ?? (await getLatestLedger()).sequence);
    const stopAt = values.to ? int('to', values.to) : null;
    for (;;) {
      const tip = (await getLatestLedger()).sequence + 1;
      const limit = stopAt ?? tip;
      while (next < limit) {
        const end = Math.min(next + windowSize, limit);
        const s = await pollRange(store, { startLedger: next, endLedger: end, watch, origin: values.origin, onStored, scanFacilitators: !values['no-facilitator-scan'] });
        console.log(`[${s.startLedger}, ${s.endLedger}) events=${s.events} txScanned=${s.txScanned} stored=${s.stored} already=${s.alreadyStored} newChannels=${s.newChannels.length} reasons=${JSON.stringify(s.reasons)}`);
        next = s.endLedger;
        if (!values.from) store.setCursor(CURSOR, next);
      }
      if (!values.poll) break;
      await new Promise((r) => setTimeout(r, int('interval', values.interval) * 1000));
    }
  } else {
    console.error('usage: npm run ingest -- --hash <txhash> | --from <ledger> [--to <ledger>] | --once | --poll');
    process.exitCode = 1;
  }
} finally {
  store.close();
}
