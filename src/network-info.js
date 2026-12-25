// Network card data. Recorded mode never touches the network and reports the ledger range of the recorded data.
// Live mode asks the RPC for the latest ledger and protocol version (cached); on failure it reports the reason and
// falls back to the last ledger in the database. It never returns a blank card or a bare HTTP error.
import { NETWORK_NAME } from './views.js';
import { TESTNET_RPC_URL } from './rpc.js';

const CACHE_MS = 30000;

/** getLatestLedger over JSON-RPC, keeping the HTTP status on failure (err.status) or a network code (err.code). */
export async function fetchLatestLedger({ url = TESTNET_RPC_URL, fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLatestLedger' }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw Object.assign(new Error('RPC request failed'), { code: e?.cause?.code || e?.code || e?.name || 'network error' });
  }
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  let body;
  try {
    body = await res.json();
  } catch {
    throw Object.assign(new Error('RPC returned invalid JSON'), { code: 'invalid JSON' });
  }
  if (body.error) throw Object.assign(new Error('RPC error'), { code: `RPC error ${body.error.code}` });
  return body.result;
}

/** Short reason for the card: "HTTP 403", "ECONNREFUSED", "TimeoutError", ... */
export function describeRpcFailure(e) {
  if (e?.status) return `HTTP ${e.status}`;
  if (e?.code) return String(e.code);
  return 'no response';
}

/**
 * @param {{ mode: 'recorded'|'live', store: object, latestLedger?: () => Promise<{sequence:number, protocolVersion:number}>,
 *           now?: () => number }} opts
 */
export function makeNetworkInfo({ mode, store, latestLedger = () => fetchLatestLedger(), now = Date.now }) {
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
      const reason = describeRpcFailure(e);
      value = { name: NETWORK_NAME, mode, source: 'stored', latestLedger: range.max, protocolVersion: null, rpcError: reason,
        summary: range.max === null ? `RPC unreachable (${reason}), nothing indexed yet` : `RPC unreachable (${reason}), showing last indexed ledger ${range.max}` };
    }
    cache = { at: now(), value };
    return { ...value, ledgerRange: range };
  };
}
