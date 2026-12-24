// Reconciler: compares merchant receipts with the ledger. A pure function (no I/O, no clock).
// Amounts are compared as BigInt base units of the same registered asset. Nothing is summed across assets.
//
// Receipts with a tx-hash reference (mpp-charge, x402), checked in this order:
//   duplicate_reference  another receipt already claims this tx (the earliest receipt by receivedAt is evaluated,
//                        later ones get this status)
//   not_found            the tx is not in the database (not ingested, or does not exist)
//   failed_on_chain      the tx exists but failed
//   recipient_mismatch   no registered-asset transfer to the receipt's merchant in the tx
//   asset_mismatch       transfers to the merchant exist, but not in the receipt's asset
//   payer_mismatch       (addition) the receipt names a payer, but no matching transfer comes from that payer
//   amount_mismatch      the summed transfer amount differs from the receipt amount
//   matched              all checks pass; for mpp-charge and x402 this upgrades the payment to "confirmed"
// Ledger-only:
//   unreported           a registered-asset transfer to a watched merchant that no receipt references
//                        (channel open/close transactions are covered by the session results instead)
// Sessions (mpp-session receipts reference the channel contract ID):
//   session_settled         channel closed and reported total == withdrawn amount
//   session_total_mismatch  channel closed and reported total != withdrawn amount
//   refundable_channel      channel not closed and latest ledger > open ledger + refund_waiting_period (the
//                           contract's own waiting period has elapsed); locked = deposit - withdrawn - refunded
//   stale_channel           channel not closed and open longer than a CONFIGURED age (staleAfterSeconds, default
//                           3600, env CHANNEL_STALE_AFTER_SECONDS); takes precedence over refundable
//   session_open            (addition) channel not closed, neither refundable nor stale
// `now` (ms) and `channels[].open_at` (ISO time of the open tx) are inputs, so the function stays pure.
//   unreported              channel closed with a withdrawal but no session receipts
//   not_found / asset_mismatch / recipient_mismatch for individual session receipts that do not fit their channel
export const RECON_VERSION = 'recon-2026-12-24.2';

const sum = (xs) => xs.reduce((s, x) => s + x, 0n);
const transferAmount = (data) => BigInt(typeof data === 'object' && data !== null ? data.amount : data);
const byArrival = (a, b) => (a.received_at < b.received_at ? -1 : a.received_at > b.received_at ? 1 : a.receipt_id < b.receipt_id ? -1 : 1);

/** Registered-asset SAC transfer events in a decoded tx: [{ assetId, from, to, amount: bigint }] */
export function sacTransfers(tx, isRegistered) {
  return tx.events
    .filter((e) => e.topics[0] === 'transfer' && e.topics.length >= 3 && e.contractId && isRegistered(e.contractId))
    .map((e) => ({ assetId: e.contractId, from: e.topics[1], to: e.topics[2], amount: transferAmount(e.data) }));
}

/**
 * @param {object} input
 * @param {Array<{receipt_id:string, received_at:string, origin:string, body:object}>} input.receipts
 * @param {Map<string, object>} input.txs                 hash -> decoded tx (src/decode.js)
 * @param {Map<string, object>} input.payments            hash -> payment row
 * @param {Array<object>} input.channels                  channel rows
 * @param {Set<string>} input.merchants                   watched merchant accounts
 * @param {{ value: number|null, source: string }} input.latestLedger
 * @param {string} input.network                          our network name, e.g. "testnet"
 * @param {(key:object)=>boolean} input.isRegisteredAsset
 * @returns {{ results: object[], confirmations: {txHash:string, receiptId:string}[] }}
 */
export const DEFAULT_STALE_AFTER_SECONDS = 3600;

export function reconcile({ receipts, txs, payments, channels, merchants, latestLedger, network, isRegisteredAsset, now = null, staleAfterSeconds = DEFAULT_STALE_AFTER_SECONDS }) {
  if (!Number.isSafeInteger(staleAfterSeconds) || staleAfterSeconds <= 0) throw new RangeError(`staleAfterSeconds must be a positive integer, got ${staleAfterSeconds}`);
  const results = [];
  const confirmations = [];
  const registered = (assetId) => isRegisteredAsset({ chain: 'stellar', network, assetId });
  const assetKey = (assetId) => ({ chain: 'stellar', network, assetId });
  const push = (r) => results.push({ ruleVersion: RECON_VERSION, expectedAmount: null, observedAmount: null, asset: null, ...r });

  const txReceipts = receipts.filter((r) => r.body.protocol !== 'mpp-session');
  const sessionReceipts = receipts.filter((r) => r.body.protocol === 'mpp-session');
  const referenced = new Set(txReceipts.map((r) => r.body.reference));

  // ---- receipts that reference a transaction ----
  const groups = new Map();
  for (const r of txReceipts) {
    if (!groups.has(r.body.reference)) groups.set(r.body.reference, []);
    groups.get(r.body.reference).push(r);
  }
  for (const [ref, group] of groups) {
    group.sort(byArrival);
    const [primary, ...dups] = group;
    for (const d of dups) {
      push({
        subjectType: 'receipt', subjectId: d.receipt_id, status: 'duplicate_reference', asset: d.body.asset, expectedAmount: d.body.amount,
        evidence: { reasons: [`tx ${ref} is already claimed by receipt ${primary.receipt_id} (received first)`], reference: ref, firstReceiptId: primary.receipt_id, origin: d.origin },
      });
    }
    const r = primary.body;
    const base = { subjectType: 'receipt', subjectId: primary.receipt_id, asset: r.asset, expectedAmount: r.amount };
    const ev = { reference: ref, protocol: r.protocol, origin: primary.origin, ...(dups.length ? { alsoClaimedBy: dups.map((d) => d.receipt_id) } : {}) };
    const tx = txs.get(ref);
    if (!tx) {
      push({ ...base, status: 'not_found', evidence: { ...ev, reasons: [`tx ${ref} is not in the database (not ingested yet, or it does not exist on testnet)`] } });
      continue;
    }
    if (tx.status !== 'SUCCESS') {
      push({ ...base, status: 'failed_on_chain', evidence: { ...ev, ledger: tx.ledger, reasons: [`tx ${ref} has status ${tx.status} on-chain`] } });
      continue;
    }
    const transfers = sacTransfers(tx, registered);
    const toMerchant = transfers.filter((t) => t.to === r.merchant);
    if (toMerchant.length === 0) {
      push({ ...base, status: 'recipient_mismatch', evidence: { ...ev, ledger: tx.ledger, reasons: [`no registered-asset transfer to merchant ${r.merchant}`], recipientsSeen: [...new Set(transfers.map((t) => t.to))] } });
      continue;
    }
    const sameAsset = toMerchant.filter((t) => t.assetId === r.asset.assetId);
    if (sameAsset.length === 0) {
      push({ ...base, status: 'asset_mismatch', evidence: { ...ev, ledger: tx.ledger, reasons: [`transfers to the merchant are in ${[...new Set(toMerchant.map((t) => t.assetId))].join(', ')}, not ${r.asset.assetId}`] } });
      continue;
    }
    const fromPayer = r.payer ? sameAsset.filter((t) => t.from === r.payer) : sameAsset;
    if (fromPayer.length === 0) {
      push({ ...base, status: 'payer_mismatch', evidence: { ...ev, ledger: tx.ledger, reasons: [`no transfer from payer ${r.payer}; payers seen: ${[...new Set(sameAsset.map((t) => t.from))].join(', ')}`] } });
      continue;
    }
    const observed = sum(fromPayer.map((t) => t.amount));
    const observedAmount = observed.toString();
    if (observed !== BigInt(r.amount)) {
      push({ ...base, status: 'amount_mismatch', observedAmount, evidence: { ...ev, ledger: tx.ledger, reasons: [`receipt says ${r.amount} base units, the ledger shows ${observedAmount} to the merchant in this asset`] } });
      continue;
    }
    const payment = payments.get(ref);
    const reasons = [`transfer of ${observedAmount} base units of ${r.asset.assetId} to ${r.merchant}${r.payer ? ` from ${r.payer}` : ''} matches the receipt`];
    if (payment) reasons.push(`classifier said ${payment.class}/${payment.tier}`);
    if (payment && r.protocol === 'x402' && payment.class !== 'x402') reasons.push(`note: receipt says x402 but the on-chain shape did not match the x402 rule (facilitator list may be incomplete)`);
    if (payment && r.protocol === 'mpp-charge' && payment.class === 'x402') reasons.push('note: receipt says mpp-charge but the tx looks like a facilitator-submitted x402 settlement (a sponsored MPP charge could look the same)');
    const confirms = (r.protocol === 'mpp-charge' || r.protocol === 'x402') && !!payment;
    if (confirms) {
      confirmations.push({ txHash: ref, receiptId: primary.receipt_id });
      reasons.push(`payment upgraded to confirmed by receipt ${primary.receipt_id}`);
    }
    push({ ...base, status: 'matched', observedAmount, evidence: { ...ev, ledger: tx.ledger, reasons, confirmsPayment: confirms } });
  }

  // ---- ledger-only: transfers to watched merchants that nobody reported ----
  for (const [hash, tx] of txs) {
    if (tx.status !== 'SUCCESS' || referenced.has(hash)) continue;
    const cls = payments.get(hash)?.class;
    if (cls === 'mpp_channel_open' || cls === 'mpp_channel_close') continue;
    const perAsset = new Map();
    for (const t of sacTransfers(tx, registered)) {
      if (!merchants.has(t.to)) continue;
      const k = `${t.assetId} ${t.to}`;
      perAsset.set(k, { assetId: t.assetId, to: t.to, amount: (perAsset.get(k)?.amount ?? 0n) + t.amount });
    }
    for (const { assetId, to, amount } of perAsset.values()) {
      push({
        subjectType: 'tx', subjectId: perAsset.size > 1 ? `${hash}:${assetId}:${to}` : hash, status: 'unreported', asset: assetKey(assetId),
        observedAmount: amount.toString(),
        evidence: { reasons: [`ledger shows ${amount} base units to merchant ${to} with no receipt referencing this tx`], tx: hash, ledger: tx.ledger, classifier: cls ?? null },
      });
    }
  }

  // ---- sessions ----
  const channelById = new Map(channels.map((c) => [c.contract_id, c]));
  const valid = new Map(); // channel -> receipts
  for (const rr of sessionReceipts) {
    const r = rr.body;
    const base = { subjectType: 'receipt', subjectId: rr.receipt_id, asset: r.asset, expectedAmount: r.amount };
    const ch = channelById.get(r.reference);
    if (!ch) {
      push({ ...base, status: 'not_found', evidence: { reasons: [`channel ${r.reference} is not known (no deployment from a known channel wasm has been ingested)`], reference: r.reference, origin: rr.origin } });
      continue;
    }
    if (ch.token !== r.asset.assetId) {
      push({ ...base, status: 'asset_mismatch', evidence: { reasons: [`channel token is ${ch.token}, receipt asset is ${r.asset.assetId}`], reference: r.reference, origin: rr.origin } });
      continue;
    }
    if (ch.to_address !== r.merchant) {
      push({ ...base, status: 'recipient_mismatch', evidence: { reasons: [`channel recipient is ${ch.to_address}, receipt merchant is ${r.merchant}`], reference: r.reference, origin: rr.origin } });
      continue;
    }
    if (!valid.has(ch.contract_id)) valid.set(ch.contract_id, []);
    valid.get(ch.contract_id).push(rr);
  }

  for (const ch of channels) {
    const rs = valid.get(ch.contract_id) || [];
    const reported = sum(rs.map((r) => BigInt(r.body.amount)));
    const withdrawn = BigInt(ch.withdrawn ?? '0');
    const locked = BigInt(ch.deposit ?? '0') - withdrawn - BigInt(ch.refunded ?? '0');
    const asset = ch.token && registered(ch.token) ? assetKey(ch.token) : null;
    const facts = {
      channel: ch.contract_id, channelStatus: ch.status, ...(ch.status === 'closing' ? { channelStatusInferred: true } : {}),
      deposit: ch.deposit, withdrawn: ch.withdrawn, refunded: ch.refunded, reportedTotal: reported.toString(), receipts: rs.map((r) => r.receipt_id),
      openTx: ch.open_tx, closeTx: ch.close_tx,
    };
    let status;
    const reasons = [];
    if (ch.status === 'closed') {
      if (rs.length === 0 && withdrawn > 0n) {
        status = 'unreported';
        reasons.push(`channel closed with ${withdrawn} base units withdrawn to ${ch.to_address}, but no session receipts reference it`);
      } else if (reported === withdrawn) {
        status = 'session_settled';
        reasons.push(`reported total ${reported} equals the ${withdrawn} withdrawn at close`);
      } else {
        status = 'session_total_mismatch';
        reasons.push(`reported total ${reported} differs from the ${withdrawn} withdrawn at close`);
      }
    } else {
      // Not closed. Two independent checks:
      //  refundable: derived from the CONTRACT's refund waiting period (ledgers since open)
      //  stale:      a CONFIGURED age threshold (staleAfterSeconds, default 1 hour) since the open tx closed
      const refundable = latestLedger.value !== null && ch.open_ledger !== null && ch.refund_waiting_period !== null &&
        latestLedger.value > ch.open_ledger + ch.refund_waiting_period;
      const openedMs = ch.open_at ? Date.parse(ch.open_at) : NaN;
      const ageSeconds = Number.isFinite(openedMs) && Number.isFinite(now) ? Math.floor((now - openedMs) / 1000) : null;
      const stale = ageSeconds !== null && ageSeconds > staleAfterSeconds;
      facts.refundable = refundable;
      facts.ageSeconds = ageSeconds;
      facts.staleAfterSeconds = staleAfterSeconds;
      facts.staleThresholdIsConfigured = true;
      if (stale) {
        status = 'stale_channel';
        reasons.push(`not closed and open for ${ageSeconds} s, longer than the configured threshold of ${staleAfterSeconds} s (CHANNEL_STALE_AFTER_SECONDS); ${locked} base units still locked`);
      } else if (refundable) {
        status = 'refundable_channel';
        reasons.push(`not closed; latest ledger ${latestLedger.value} (${latestLedger.source}) is past open ledger ${ch.open_ledger} + refund_waiting_period ${ch.refund_waiting_period}, so the contract's refund waiting period has elapsed; ${locked} base units still locked`);
      } else {
        status = 'session_open';
        reasons.push(latestLedger.value === null
          ? 'not closed; latest ledger unknown, refund waiting period not evaluated'
          : `not closed; still inside the refund waiting period (latest ledger ${latestLedger.value}, ${latestLedger.source})`);
      }
      if (stale && refundable) reasons.push("the contract's refund waiting period has also elapsed");
      if (ageSeconds === null) reasons.push('open time unknown; the configured stale threshold was not evaluated');
    }
    if (ch.status === 'closing') reasons.push("channel status 'closing' is inferred: close_start has not been observed on a real transaction");
    const holdsFunds = status === 'stale_channel' || status === 'refundable_channel';
    push({
      subjectType: 'channel', subjectId: ch.contract_id, status, asset,
      expectedAmount: rs.length ? reported.toString() : null,
      observedAmount: holdsFunds ? locked.toString() : withdrawn.toString(),
      evidence: { ...facts, reasons, ...(holdsFunds ? { lockedAmount: locked.toString() } : {}) },
    });
    for (const r of rs) {
      push({
        subjectType: 'receipt', subjectId: r.receipt_id, status, asset: r.body.asset, expectedAmount: r.body.amount,
        evidence: { reasons: [`part of channel ${ch.contract_id}: ${reasons[0]}`], channel: ch.contract_id, origin: r.origin },
      });
    }
  }

  return { results, confirmations };
}
