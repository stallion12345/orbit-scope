// Ingestion CLI (Stellar testnet only). Live mode: needs network access; no keys are needed to READ the ledger,
// but MERCHANT_PUBLIC / WATCH_MERCHANTS must be set to watch merchant transfers.
//   npm run ingest                                   poll from the saved cursor (default mode), forever
//   npm run ingest -- --once                         one pass from the saved cursor to the chain tip
//   npm run ingest -- --hash <txhash> [--origin synthetic]
//   npm run ingest -- --from <ledger> [--to <ledger>]   backfill (end exclusive); facilitator scan off by default
// Facilitator scan: 'auto' (only windows of <= FACILITATOR_SCAN_MAX_LEDGERS ledgers), or force with
// --facilitator-scan / --no-facilitator-scan.
import { parseArgs } from 'node:util';
import { openDb } from '../src/db.js';
import { ingestHash } from '../src/ingest.js';
import { pollRange, FACILITATOR_SCAN_MAX_LEDGERS } from '../src/poller.js';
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
    interval: { type: 'string', default: '5' },
    window: { type: 'string' },
    'facilitator-scan': { type: 'boolean' },
    'no-facilitator-scan': { type: 'boolean' },
  },
});

const CURSOR = 'poll:nextLedger';
const int = (name, v) => {
  if (!/^[0-9]+$/.test(v) || Number(v) <= 0) throw new Error(`--${name} must be a positive integer`);
  return Number(v);
};
if (!['live', 'synthetic'].includes(values.origin)) throw new Error("--origin must be 'live' or 'synthetic'");
const scanMode = values['no-facilitator-scan'] ? false : values['facilitator-scan'] ? true : 'auto';

const store = openDb();
const watch = loadWatchConfig();
const derive = makeDeriver(store, watch);
const onStored = (hash) => derive.deriveTx(hash);

try {
  if (values.hash) {
    const r = await ingestHash(store, values.hash.trim(), { origin: values.origin, onStored });
    console.log(JSON.stringify(r));
    if (r.status === 'stored') console.log(JSON.stringify(store.getPayment(values.hash.trim()), null, 2));
  } else {
    if (watch.merchants.length === 0) console.warn('warning: no MERCHANT_PUBLIC / WATCH_MERCHANTS set; merchant transfers will not be watched');
    const backfill = !!values.from;
    const poll = !backfill && !values.once;
    // Polling keeps windows small so the facilitator scan stays on; backfills use larger windows.
    const windowSize = values.window ? int('window', values.window) : backfill && scanMode !== true ? 500 : FACILITATOR_SCAN_MAX_LEDGERS;
    let next = backfill ? int('from', values.from) : Number(store.getCursor(CURSOR) ?? (await getLatestLedger()).sequence);
    const stopAt = values.to ? int('to', values.to) : null;
    console.log(`mode=${backfill ? 'backfill' : poll ? 'poll' : 'once'} from=${next} window=${windowSize} facilitatorScan=${scanMode} (auto = on for windows <= ${FACILITATOR_SCAN_MAX_LEDGERS} ledgers)`);
    for (;;) {
      const tip = (await getLatestLedger()).sequence + 1;
      const limit = stopAt ?? tip;
      while (next < limit) {
        const end = Math.min(next + windowSize, limit);
        const s = await pollRange(store, { startLedger: next, endLedger: end, watch, origin: values.origin, onStored, scanFacilitators: scanMode });
        console.log(`[${s.startLedger}, ${s.endLedger}) events=${s.events} facilitatorScan=${s.facilitatorScan} txScanned=${s.txScanned} stored=${s.stored} already=${s.alreadyStored} newChannels=${s.newChannels.length} reasons=${JSON.stringify(s.reasons)}`);
        next = s.endLedger;
        if (!backfill) store.setCursor(CURSOR, next);
      }
      if (!poll) break;
      await new Promise((r) => setTimeout(r, int('interval', values.interval) * 1000));
    }
  }
} finally {
  store.close();
}
