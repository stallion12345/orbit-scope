// Ledger-range poller. Finds relevant transactions in [startLedger, endLedger) and stores their raw RPC records.
//
// Watches (see README "Ingestion"):
// 1. SAC transfer events of registered assets whose "to" topic is a configured merchant      (getEvents)
// 2. "open" events from any contract, kept only if the tx deploys a KNOWN channel wasm hash   (getEvents + getTransaction)
// 3. all events from known channel contracts (channel table + channels discovered in this run) (getEvents)
// 4. transactions whose source or fee-bump fee source is a configured facilitator account    (getTransactions scan)
//
// RPC limits honoured: getEvents max 5 filters/request, 5 contractIds and 5 topic filters per filter, limit <= 10000;
// getTransactions limit <= 200. Requests outside the node's retention window are refused up front.
import { xdr, Address } from '@stellar/stellar-sdk';
import { getEventsRaw, getTransactionsRaw, getTransactionRaw, getHealth } from './rpc.js';
import { decodeRpcEvent, decodeTransaction, decodeEnvelopeAccounts } from './decode.js';

const EVENTS_PAGE = 1000;
const TX_PAGE = 200;
const MAX_PAGES = 10000;

// The facilitator scan reads EVERY transaction in the range (getTransactions, 200 per page). Testnet carries
// about 46 transactions per ledger (459 in a 10-ledger sample on 2026-12-24), so 120 ledgers (~10 minutes)
// is about 5,500 transactions / ~28 requests. Larger ranges skip the scan unless it is forced on.
export const FACILITATOR_SCAN_MAX_LEDGERS = 120;

/** 'auto' scans only ranges of at most FACILITATOR_SCAN_MAX_LEDGERS ledgers; true/false force it. */
export function shouldScanFacilitators(mode, startLedger, endLedger) {
  if (mode === true || mode === false) return mode;
  if (mode !== 'auto') throw new RangeError(`scanFacilitators must be true, false or 'auto', got ${mode}`);
  return endLedger - startLedger <= FACILITATOR_SCAN_MAX_LEDGERS;
}

const symbolSeg = (s) => xdr.ScVal.scvSymbol(s).toXDR('base64');
const addressSeg = (a) => Address.fromString(a).toScVal().toXDR('base64');
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

export class RetentionError extends Error {
  constructor(startLedger, oldestLedger, latestLedger) {
    super(`ledger ${startLedger} is outside this RPC node's retention window (oldest ${oldestLedger}, latest ${latestLedger}). ` +
      'Stellar RPC keeps about 7 days (default 120960 ledgers); older history needs an archive source such as Galexie/Hubble.');
    this.name = 'RetentionError';
  }
}

/**
 * Build getEvents filter groups (each group = one request with at most 5 filters).
 * @param {{ assets: {assetId:string}[], merchants: string[], channels: string[], includeOpen?: boolean }} p
 */
export function buildEventRequests({ assets, merchants, channels, includeOpen = true }) {
  const filters = [];
  const transfer = symbolSeg('transfer');
  for (const ids of chunk(assets.map((a) => a.assetId), 5)) {
    for (const ms of chunk(merchants, 5)) {
      filters.push({ type: 'contract', contractIds: ids, topics: ms.map((m) => [transfer, '*', addressSeg(m), '**']) });
    }
  }
  if (includeOpen) filters.push({ type: 'contract', topics: [[symbolSeg('open')]] });
  for (const ids of chunk(channels, 5)) filters.push({ type: 'contract', contractIds: ids });
  return chunk(filters, 5);
}

async function fetchEvents(filters, startLedger, endLedger, rpc) {
  const out = [];
  let res = await getEventsRaw({ startLedger, endLedger, filters, pagination: { limit: EVENTS_PAGE } }, rpc);
  for (let page = 0; page < MAX_PAGES; page++) {
    const evs = res.events || [];
    let pastEnd = false;
    for (const e of evs) {
      if (e.ledger >= endLedger) pastEnd = true;
      else out.push(e);
    }
    if (pastEnd || evs.length < EVENTS_PAGE || !res.cursor) break;
    res = await getEventsRaw({ filters, pagination: { cursor: res.cursor, limit: EVENTS_PAGE } }, rpc);
  }
  return out;
}

/** True if the decoded tx deploys a contract from a known channel wasm and that contract is `contractId`. */
export function isKnownChannelDeploy(decoded, contractId, knownWasm) {
  return decoded.operations.some((op) => op.createContract && op.executable?.wasm && knownWasm.has(op.executable.wasm)) &&
    decoded.returnValue === contractId;
}

/**
 * @param {ReturnType<import('./db.js').openDb>} store
 * @param {{ startLedger: number, endLedger: number, watch: ReturnType<import('./watch.js').loadWatchConfig>,
 *           rpc?: object, origin?: 'live'|'synthetic', onStored?: (hash:string)=>any, scanFacilitators?: boolean,
 *           log?: (msg:string)=>void }} p
 */
export async function pollRange(store, { startLedger, endLedger, watch, rpc, origin = 'live', onStored, scanFacilitators = 'auto', log = () => {} }) {
  if (!Number.isSafeInteger(startLedger) || startLedger <= 0) throw new RangeError(`startLedger must be a positive integer, got ${startLedger}`);
  const health = await getHealth(rpc);
  if (startLedger < health.oldestLedger) throw new RetentionError(startLedger, health.oldestLedger, health.latestLedger);
  const end = Math.min(endLedger ?? health.latestLedger + 1, health.latestLedger + 1);
  const scan = shouldScanFacilitators(scanFacilitators, startLedger, end);
  const stats = { startLedger, endLedger: end, events: 0, stored: 0, alreadyStored: 0, reasons: {}, unknownOpens: 0, newChannels: [], txScanned: 0, facilitatorScan: scan };
  if (end <= startLedger) return stats;

  const assetIds = new Set(watch.assets.map((a) => a.assetId));
  const merchants = new Set(watch.merchants);
  const channels = new Set(store.listChannels().map((c) => c.contract_id));
  const hits = new Map(); // hash -> Set(reasons)
  const records = new Map(); // hash -> raw record already fetched
  const addHit = (hash, reason) => {
    if (!hits.has(hash)) hits.set(hash, new Set());
    hits.get(hash).add(reason);
  };

  const seenEvents = new Set();
  const handleEvents = async (requests) => {
    const opens = new Map();
    for (const filters of requests) {
      for (const raw of await fetchEvents(filters, startLedger, end, rpc)) {
        if (seenEvents.has(raw.id)) continue; // events must be de-duplicated by id
        seenEvents.add(raw.id);
        stats.events++;
        const ev = decodeRpcEvent(raw);
        if (assetIds.has(ev.contractId) && ev.topics[0] === 'transfer' && merchants.has(ev.topics[2])) addHit(ev.txHash, 'sac_transfer_to_merchant');
        if (ev.topics.length === 1 && ev.topics[0] === 'open' && !channels.has(ev.contractId)) opens.set(ev.txHash, ev.contractId);
        if (channels.has(ev.contractId)) addHit(ev.txHash, 'known_channel_event');
      }
    }
    return opens;
  };

  const opens = await handleEvents(buildEventRequests({ assets: watch.assets, merchants: [...merchants], channels: [...channels] }));

  // Verify "open" candidates: the topic alone is not trusted, the tx must deploy a known channel wasm.
  for (const [hash, contractId] of opens) {
    const raw = await getTransactionRaw(hash, rpc);
    if (raw.status !== 'SUCCESS') continue;
    const decoded = decodeTransaction(raw, hash);
    if (isKnownChannelDeploy(decoded, contractId, watch.knownChannelWasmHashes)) {
      records.set(hash, { raw, source: 'rpc:getTransaction' });
      addHit(hash, 'known_channel_deploy');
      channels.add(contractId);
      stats.newChannels.push(contractId);
    } else {
      stats.unknownOpens++;
    }
  }
  // Events of channels discovered in this window (e.g. opened and closed inside the same range).
  if (stats.newChannels.length) {
    await handleEvents(buildEventRequests({ assets: [], merchants: [], channels: stats.newChannels, includeOpen: false }));
  }

  if (scan && watch.facilitatorAccounts.size > 0) {
    let res = await getTransactionsRaw({ startLedger, pagination: { limit: TX_PAGE } }, rpc);
    for (let page = 0; page < MAX_PAGES; page++) {
      const txs = res.transactions || [];
      let pastEnd = false;
      for (const t of txs) {
        if (t.ledger >= end) {
          pastEnd = true;
          break;
        }
        stats.txScanned++;
        const acc = decodeEnvelopeAccounts(t.envelopeXdr);
        if (watch.facilitatorAccounts.has(acc.sourceAccount) || (acc.feeSourceAccount && watch.facilitatorAccounts.has(acc.feeSourceAccount))) {
          addHit(t.txHash, 'facilitator_source_or_fee_source');
          if (!records.has(t.txHash)) records.set(t.txHash, { raw: t, source: 'rpc:getTransactions' });
        }
      }
      if (pastEnd || txs.length < TX_PAGE || !res.cursor) break;
      res = await getTransactionsRaw({ pagination: { cursor: res.cursor, limit: TX_PAGE } }, rpc);
    }
  }

  for (const [hash, reasons] of hits) {
    for (const r of reasons) stats.reasons[r] = (stats.reasons[r] || 0) + 1;
    if (store.getRawTx(hash)) {
      stats.alreadyStored++;
      store.insertRawTx({ hash, raw: store.getRawTx(hash).raw, source: 'existing', origin }); // origin upgrade only
    } else {
      let rec = records.get(hash);
      if (!rec) rec = { raw: await getTransactionRaw(hash, rpc), source: 'rpc:getTransaction' };
      if (rec.raw.status === 'NOT_FOUND') {
        log(`tx ${hash} not found at RPC; skipped`);
        continue;
      }
      store.insertRawTx({ hash, raw: rec.raw, source: rec.source, origin });
      stats.stored++;
    }
    if (onStored) await onStored(hash);
  }
  return stats;
}
