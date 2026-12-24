// Derivation: raw_tx -> payment rows and channel state. Idempotent: running it again over the same raw data
// produces the same rows (only derived_at changes). Channel state is always recomputed from scratch from every
// raw transaction linked to the channel, so the order in which transactions arrive does not matter.
import { decodeTransaction } from './decode.js';
import { classify, extractPaymentFields } from './classify.js';
import { assetRegistry, NETWORK_TESTNET } from './assets.js';
import { ORIGIN_RANK } from './db.js';

const strongestOrigin = (origins) => origins.reduce((a, b) => (ORIGIN_RANK[b] > ORIGIN_RANK[a] ? b : a), 'live');

const LIFECYCLE = new Set(['close', 'withdraw', 'refund']);

/** Pure: compute a channel row from its decoded transactions (sorted by ledger). */
export function computeChannelState(contractId, txs) {
  const evidence = [];
  const state = {
    contractId, openTx: null, closeTx: null, wasmHash: null, token: null, fromAddress: null, toAddress: null,
    commitmentKey: null, refundWaitingPeriod: null, openLedger: null, closeLedger: null, closeEffectiveLedger: null,
  };
  let deposit = 0n;
  let withdrawn = 0n;
  let refunded = 0n;
  let status = 'open';
  for (const { decoded: tx } of txs) {
    if (tx.status !== 'SUCCESS') continue;
    const create = tx.operations.find((o) => o.createContract);
    if (create && tx.returnValue === contractId) {
      state.openTx = tx.hash;
      state.openLedger = tx.ledger;
      state.wasmHash = create.executable?.wasm ?? null;
    }
    for (const e of tx.events) {
      if (e.contractId === contractId && e.topics.length === 1 && e.topics[0] === 'open' && e.data && typeof e.data === 'object') {
        state.fromAddress = e.data.from;
        state.toAddress = e.data.to;
        state.token = e.data.token;
        state.commitmentKey = e.data.commitment_key;
        state.refundWaitingPeriod = Number(e.data.refund_waiting_period);
        evidence.push(`open in ${tx.hash} (ledger ${tx.ledger}): deposit ${e.data.amount}`);
      }
      // Deposits: any SAC transfer of the channel token into the channel (initial deposit and top-ups).
      if (e.topics[0] === 'transfer' && e.topics[2] === contractId && (!state.token || e.contractId === state.token)) {
        deposit += BigInt(e.data);
      }
      if (e.contractId !== contractId || !LIFECYCLE.has(e.topics[0])) continue;
      if (e.topics[0] === 'withdraw') {
        withdrawn += BigInt(e.data.amount);
        evidence.push(`withdraw ${e.data.amount} to ${e.data.to} in ${tx.hash}`);
      } else if (e.topics[0] === 'refund') {
        refunded += BigInt(e.data.amount);
        evidence.push(`refund ${e.data.amount} to ${e.data.from} in ${tx.hash}`);
      } else if (e.topics[0] === 'close') {
        const effective = Number(e.data.effective_at_ledger);
        state.closeEffectiveLedger = effective;
        if (effective <= tx.ledger) {
          status = 'closed';
          state.closeTx = tx.hash;
          state.closeLedger = tx.ledger;
          evidence.push(`close effective at ledger ${effective} in ${tx.hash}`);
        } else if (status !== 'closed') {
          // INFERRED: a 'close' event whose effective ledger is in the future is read as close_start.
          // This comes from the contract README; close_start has NOT been observed on a real transaction.
          status = 'closing';
          evidence.push(`close_start (inferred) in ${tx.hash}: effective at ledger ${effective}; 'closing' is inferred, close_start has not been observed on a real transaction`);
        }
      }
    }
  }
  if (status === 'closing' && refunded > 0n) status = 'closed'; // funder refund after the waiting period
  return {
    ...state, deposit: deposit.toString(), withdrawn: withdrawn.toString(), refunded: refunded.toString(), status,
    statusInferred: status === 'closing', evidence,
  };
}

/**
 * @param {ReturnType<import('./db.js').openDb>} store
 * @param {{ facilitatorAccounts: Set<string>, facilitatorByAccount?: Map<string,string>, knownChannelWasmHashes: Set<string> }} watch
 */
export function makeDeriver(store, watch) {
  const ctxFor = () => ({
    facilitatorAccounts: watch.facilitatorAccounts,
    facilitatorByAccount: watch.facilitatorByAccount,
    knownChannelWasmHashes: watch.knownChannelWasmHashes,
    knownChannels: new Map(store.listChannels().filter((c) => c.open_tx).map((c) => [c.contract_id, `deployed from known wasm in ${c.open_tx}`])),
    registry: assetRegistry,
    network: NETWORK_TESTNET,
  });

  function recomputeChannel(contractId) {
    const rows = store.listChannelRawTxs(contractId);
    const txs = rows.map((r) => ({ decoded: decodeTransaction(r.raw, r.hash), origin: r.origin }));
    const state = computeChannelState(contractId, txs);
    if (!state.openTx) return; // only channels whose deployment from a known wasm we have seen
    store.upsertChannel({ ...state, origin: strongestOrigin(txs.map((t) => t.origin)) });
  }

  /** Derive one stored tx. Returns { classification, discoveredChannel }. */
  function deriveOne(hash) {
    const row = store.getRawTx(hash);
    if (!row) throw new Error(`raw tx ${hash} is not stored`);
    const decoded = decodeTransaction(row.raw, hash);
    const ctx = ctxFor();
    let discoveredChannel = null;

    const c = classify(decoded, ctx);
    if (c.class === 'mpp_channel_open' && typeof decoded.returnValue === 'string') {
      discoveredChannel = ctx.knownChannels.has(decoded.returnValue) ? null : decoded.returnValue;
      ctx.knownChannels.set(decoded.returnValue, `deployed from known wasm in ${hash}`);
      store.linkChannelTx(decoded.returnValue, hash);
    }
    const touched = new Set();
    for (const e of decoded.events) if (ctx.knownChannels.has(e.contractId)) touched.add(e.contractId);
    for (const e of decoded.events) if (e.topics[0] === 'transfer' && ctx.knownChannels.has(e.topics[2])) touched.add(e.topics[2]);
    for (const o of decoded.operations) if (ctx.knownChannels.has(o.contract)) touched.add(o.contract);
    for (const id of touched) store.linkChannelTx(id, hash);

    const fields = extractPaymentFields(decoded, c, ctx);
    store.upsertPayment({
      txHash: hash, class: c.class, tier: c.tier, evidence: c.evidence, ruleVersion: c.ruleVersion,
      ...fields, origin: row.origin, ledger: row.ledger, closedAt: row.closed_at,
    });
    for (const id of touched) recomputeChannel(id);
    return { classification: c, discoveredChannel };
  }

  function deriveAll() {
    // Two passes: the first discovers channels from their deployments, the second classifies everything
    // with the complete channel list (so a close stored before its open is still classified correctly).
    const hashes = store.listRawTxHashes();
    for (const h of hashes) deriveOne(h);
    for (const h of hashes) deriveOne(h);
    return hashes.length;
  }

  return {
    deriveAll,
    /** Derive one tx; if it reveals a new channel, re-derive everything so earlier channel txs are linked. */
    deriveTx(hash) {
      const { discoveredChannel } = deriveOne(hash);
      if (discoveredChannel) deriveAll();
    },
  };
}
