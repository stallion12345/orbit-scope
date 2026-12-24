// API views: turn database rows into the JSON the API returns. Pure functions.
import { assetRegistry } from './assets.js';
import { formatAmount } from './amount.js';

export const TESTNET_NOTICE = 'Testnet XLM, no monetary value';
export const EXPLORER = 'https://stellar.expert/explorer/testnet';

// Plain-language explanations shown as tooltips in the dashboard.
export const TIER_HELP = Object.freeze({
  unclassified: 'unclassified: a plain transfer with no protocol marker on-chain; not known to be an agent or MPP payment',
  probable: 'probable: submitted by a known x402 facilitator, not confirmed by a receipt',
  structural: 'structural: the on-chain structure proves a one-way payment channel; it does not prove MPP was used',
  confirmed: 'confirmed: a merchant receipt matches this transaction exactly (amount, asset, recipient)',
});

// Labels come ONLY from effectiveClass; a transaction is never shown as an agent/MPP payment otherwise.
export const CLASS_LABELS = Object.freeze({
  mpp_charge: 'MPP charge (confirmed by receipt)',
  x402: 'x402 payment',
  mpp_channel_open: 'Channel open',
  mpp_channel_close: 'Channel close',
  transfer: 'Transfer (no protocol marker)',
  contract_deploy: 'Contract deploy (unknown code)',
  failed: 'Failed transaction',
  other: 'Other',
});

export const STATUS_HELP = Object.freeze({
  matched: 'receipt matches the ledger',
  not_found: 'receipt references a transaction that is not in the database',
  failed_on_chain: 'receipt references a transaction that failed on-chain',
  amount_mismatch: 'receipt amount differs from the amount on the ledger',
  recipient_mismatch: 'no transfer to the receipt merchant in that transaction',
  asset_mismatch: 'the ledger shows a different asset than the receipt',
  payer_mismatch: 'the named payer did not send the funds',
  duplicate_reference: 'another receipt already claims this transaction',
  unreported: 'a transfer to the merchant that no receipt mentions',
  session_settled: 'reported session total equals the amount settled at close',
  session_total_mismatch: 'reported session total differs from the amount settled at close',
  refundable_channel: "channel still open after the contract's refund waiting period; the funder can reclaim the locked funds",
  stale_channel: 'channel open longer than the configured age threshold',
  session_open: 'channel open, inside its waiting period',
});

export const ATTENTION_STATUSES = Object.freeze([
  'amount_mismatch', 'payer_mismatch', 'recipient_mismatch', 'asset_mismatch', 'not_found', 'failed_on_chain',
  'duplicate_reference', 'session_total_mismatch', 'refundable_channel', 'stale_channel',
]);
const CHANNEL_ONLY = new Set(['refundable_channel', 'stale_channel', 'session_open', 'session_settled', 'session_total_mismatch']);

/** Does this reconciliation row need a human? Channel-level statuses are reported once, on the channel row. */
export function needsAttention(row) {
  if (!ATTENTION_STATUSES.includes(row.status)) return false;
  if (CHANNEL_ONLY.has(row.status) && row.subject_type !== 'channel') return false;
  return true;
}

const TX_HASH = /^[0-9a-f]{64}$/;
/** Link for a reconciliation subject: explorer tx for tx hashes, explorer contract for channels. */
export function subjectLink(row, receipt) {
  if (row.subject_type === 'channel') return `${EXPLORER}/contract/${row.subject_id}`;
  const hash = row.subject_type === 'tx' ? row.subject_id.slice(0, 64) : receipt?.reference;
  if (hash && TX_HASH.test(hash) && row.status !== 'not_found') return `${EXPLORER}/tx/${hash}`;
  if (receipt?.protocol === 'mpp-session') return `${EXPLORER}/contract/${receipt.reference}`;
  return null;
}

export function reconciliationView(row, receipt) {
  const asset = row.asset_id ? assetView(row.asset_chain, row.asset_network, row.asset_id) : null;
  return {
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    status: row.status,
    statusHelp: STATUS_HELP[row.status] ?? null,
    needsAttention: needsAttention(row),
    asset,
    expected: amountView(row.expected_amount, asset),
    observed: amountView(row.observed_amount, asset),
    evidence: row.evidence,
    ruleVersion: row.rule_version,
    link: subjectLink(row, receipt),
    reference: receipt?.reference ?? null,
    origin: receipt?.origin ?? row.evidence?.origin ?? null,
  };
}

/** Per-asset payment counts and totals by effectiveTier (never summed across assets). Input: paymentView objects. */
export function paymentSummary(payments) {
  const perAsset = new Map();
  let withoutAsset = 0;
  for (const p of payments) {
    if (!p.asset) {
      withoutAsset++;
      continue;
    }
    const k = `${p.asset.key.chain}:${p.asset.key.network}:${p.asset.key.assetId}`;
    if (!perAsset.has(k)) perAsset.set(k, { asset: p.asset, byTier: {} });
    const t = (perAsset.get(k).byTier[p.effectiveTier] ||= { count: 0, total: 0n });
    t.count++;
    if (p.amount) t.total += BigInt(p.amount.baseUnits);
  }
  return {
    assets: [...perAsset.values()].map(({ asset, byTier }) => ({
      asset,
      byTier: Object.fromEntries(Object.entries(byTier).map(([tier, v]) => [tier, { count: v.count, total: amountView(v.total.toString(), asset) }])),
    })),
    withoutAsset,
  };
}

/** 'confirmed' if a matching receipt confirmed the payment, otherwise the classifier's tier. */
export function effectiveTier(payment) {
  return payment.confirmed_receipt_id ? 'confirmed' : payment.tier;
}

/** The class after receipts: a confirmed mpp-charge receipt makes it 'mpp_charge', a confirmed x402 receipt 'x402'. */
export function effectiveClass(payment, confirmingReceipt) {
  if (!payment.confirmed_receipt_id || !confirmingReceipt) return payment.class;
  if (confirmingReceipt.protocol === 'mpp-charge') return 'mpp_charge';
  if (confirmingReceipt.protocol === 'x402') return 'x402';
  return payment.class;
}

const shortId = (id) => (typeof id === 'string' && id.length > 12 ? `${id.slice(0, 4)}…${id.slice(-4)}` : id);

/** Asset key + display fields. Unknown assets throw (never guess decimals). */
export function assetView(chain, network, assetId) {
  if (!assetId) return null;
  const a = assetRegistry.lookup({ chain, network, assetId });
  return { key: { chain, network, assetId }, symbol: a.symbol, decimals: a.decimals, issuer: a.issuer, displayName: a.displayName, shortId: shortId(assetId) };
}

export function amountView(amount, asset) {
  if (amount === null || amount === undefined) return null;
  return { baseUnits: amount, display: asset ? formatAmount(amount, asset.decimals, { symbol: asset.symbol }) : null };
}

export function paymentView(p, receiptsById = new Map()) {
  const asset = assetView(p.asset_chain, p.asset_network, p.asset_id);
  const receipt = p.confirmed_receipt_id ? receiptsById.get(p.confirmed_receipt_id) : null;
  const eClass = effectiveClass(p, receipt);
  const eTier = effectiveTier(p);
  return {
    txHash: p.tx_hash,
    explorer: `${EXPLORER}/tx/${p.tx_hash}`,
    label: CLASS_LABELS[eClass] ?? eClass,
    tierHelp: TIER_HELP[eTier],
    ledger: p.ledger,
    closedAt: p.closed_at,
    class: p.class,
    tier: p.tier,
    effectiveClass: eClass,
    effectiveTier: eTier,
    confirmedByReceipt: p.confirmed_receipt_id,
    evidence: p.evidence,
    ruleVersion: p.rule_version,
    asset,
    amount: amountView(p.amount, asset),
    payer: p.payer,
    payee: p.payee,
    origin: p.origin,
  };
}

export function channelView(c, recon = null) {
  const asset = c.token ? safeAsset('stellar', 'testnet', c.token) : null;
  const reconciliation = recon && {
    status: recon.status,
    statusHelp: STATUS_HELP[recon.status] ?? null,
    reportedTotal: amountView(recon.evidence?.reportedTotal ?? null, asset),
    settled: amountView(c.withdrawn, asset),
    locked: amountView(recon.evidence?.lockedAmount ?? null, asset),
    receipts: recon.evidence?.receipts ?? [],
    staleAfterSeconds: recon.evidence?.staleAfterSeconds ?? null,
    ageSeconds: recon.evidence?.ageSeconds ?? null,
    reasons: recon.evidence?.reasons ?? [],
  };
  return {
    contractId: c.contract_id,
    status: c.status,
    statusInferred: c.status === 'closing',
    ...(c.status === 'closing' ? { statusNote: "'closing' is inferred: close_start has not been observed on a real transaction" } : {}),
    openTx: c.open_tx,
    closeTx: c.close_tx,
    wasmHash: c.wasm_hash,
    asset,
    from: c.from_address,
    to: c.to_address,
    refundWaitingPeriodLedgers: c.refund_waiting_period,
    openLedger: c.open_ledger,
    closeLedger: c.close_ledger,
    deposit: amountView(c.deposit, asset),
    withdrawn: amountView(c.withdrawn, asset),
    refunded: amountView(c.refunded, asset),
    evidence: c.evidence,
    origin: c.origin,
    link: `${EXPLORER}/contract/${c.contract_id}`,
    reconciliation,
  };
}

function safeAsset(chain, network, assetId) {
  return assetRegistry.has({ chain, network, assetId }) ? assetView(chain, network, assetId) : null;
}

export function receiptView(r, reconByReceipt = new Map()) {
  const asset = assetView(r.asset_chain, r.asset_network, r.asset_id);
  const rec = reconByReceipt.get(r.receipt_id);
  return {
    receiptId: r.receipt_id,
    protocol: r.protocol,
    merchant: r.merchant,
    payer: r.payer,
    asset,
    amount: amountView(r.amount, asset),
    reference: r.reference,
    resource: r.resource,
    reportedAt: r.reported_at,
    receivedAt: r.received_at,
    origin: r.origin,
    reconciliation: rec ? { status: rec.status, evidence: rec.evidence, ruleVersion: rec.rule_version } : null,
  };
}

/**
 * Per-asset reconciliation summary. Totals are per asset only; nothing is summed across assets.
 * @param {Array<object>} results reconciliation_result rows
 */
export function reconciliationSummary(results) {
  const perAsset = new Map();
  const noAsset = { count: 0, byStatus: {} };
  for (const r of results) {
    if (!r.asset_id) {
      noAsset.count++;
      noAsset.byStatus[r.status] = (noAsset.byStatus[r.status] || 0) + 1;
      continue;
    }
    const k = `${r.asset_chain}:${r.asset_network}:${r.asset_id}`;
    if (!perAsset.has(k)) perAsset.set(k, { asset: assetView(r.asset_chain, r.asset_network, r.asset_id), bySubject: {} });
    const s = (perAsset.get(k).bySubject[r.subject_type] ||= {});
    const e = (s[r.status] ||= { count: 0, expected: 0n, observed: 0n });
    e.count++;
    if (r.expected_amount) e.expected += BigInt(r.expected_amount);
    if (r.observed_amount) e.observed += BigInt(r.observed_amount);
  }
  return {
    notice: TESTNET_NOTICE,
    note: 'Totals are per asset (amounts of different assets are never added together) and per subject type: ' +
      'receipt = merchant claims, tx = ledger-only transfers, channel = session settlements. A channel and its session ' +
      'receipts describe the same funds, so do not add subject types together.',
    assets: [...perAsset.values()].map(({ asset, bySubject }) => ({
      asset,
      bySubject: Object.fromEntries(Object.entries(bySubject).map(([subject, byStatus]) => [subject,
        Object.fromEntries(Object.entries(byStatus).map(([status, v]) => [status, {
          count: v.count,
          expected: amountView(v.expected.toString(), asset),
          observed: amountView(v.observed.toString(), asset),
        }])),
      ])),
    })),
    withoutAsset: noAsset,
  };
}
