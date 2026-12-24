// Network card data. Live mode asks the RPC for the latest ledger and protocol version (cached); recorded mode never
// touches the network and reports the ledger range of the recorded data instead.
import { NETWORK_NAME } from './views.js';
import { rpcCall } from './rpc.js';

const CACHE_MS = 30000;

/**
 * @param {{ mode: 'recorded'|'live', store: object, latestLedger?: () => Promise<{sequence:number, protocolVersion:number}>,
 *           now?: () => number }} opts
 */
export function makeNetworkInfo({ mode, store, latestLedger = () => rpcCall('getLatestLedger', undefined, { retries: 0 }), now = Date.now }) {
  if (mode !== 'recorded' && mode !== 'live') throw new RangeError(`mode must be 'recorded' or 'live', got ${mode}`);
  let cache = null;
  return async function networkInfo() {
    const range = { min: store.minStoredLedger(), max: store.maxStoredLedger() };
    if (mode === 'recorded') {
      return { name: NETWORK_NAME, mode, source: 'recorded', ledgerRange: range, latestLedger: null, protocolVersion: null,
        summary: range.min === null ? 'recorded data, no ledgers loaded' : `recorded data, ledgers ${range.min} to ${range.max}` };
    }
    if (cache && now() - cache.at < CACHE_MS) return { ...cache.value, ledgerRange: range };
    let value;
    try {
      const r = await latestLedger();
      value = { name: NETWORK_NAME, mode, source: 'rpc', latestLedger: r.sequence, protocolVersion: r.protocolVersion ?? null, fetchedAt: new Date(now()).toISOString(),
        summary: `ledger ${r.sequence}${r.protocolVersion ? `, protocol ${r.protocolVersion}` : ''}` };
    } catch (e) {
      value = { name: NETWORK_NAME, mode, source: 'stored', latestLedger: range.max, protocolVersion: null, rpcError: String(e.message ?? e).slice(0, 200),
        summary: range.max === null ? 'RPC unreachable; nothing indexed yet' : `RPC unreachable; latest indexed ledger ${range.max}` };
    }
    cache = { at: now(), value };
    return { ...value, ledgerRange: range };
  };
}
