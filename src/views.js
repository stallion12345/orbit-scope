// API views: turn database rows into the JSON the API returns. Pure functions.
import { assetRegistry } from './assets.js';
import { formatAmount } from './amount.js';

export const NETWORK_NAME = 'Stellar Testnet';
export const EXPLORER = 'https://stellar.expert/explorer/testnet';

// Tier definitions, shown as tooltips and on the Methodology page. The probable wording is fixed by the spec.
export const TIER_HELP = Object.freeze({
  unclassified: 'unclassified: a SAC transfer or other transaction with no protocol marker on-chain; not known to be an agent or MPP payment',
  probable: 'probable: submitted by a known x402 facilitator, not confirmed by a receipt',
  structural: 'structural: deploys or settles a one-way payment channel from known contract code; this proves a channel, not that MPP was used',
  confirmed: 'confirmed: a merchant receipt matches this transaction hash exactly (amount in stroops, asset contract, recipient)',
});

// Labels come ONLY from effectiveClass; a transaction is never shown as an agent/MPP payment otherwise.
export const CLASS_LABELS = Object.freeze({
  mpp_charge: 'MPP charge (confirmed by receipt)',
  x402: 'x402 settlement',
  mpp_channel_open: 'Channel open',
  mpp_channel_close: 'Channel close',
  transfer: 'SAC transfer (no protocol marker)',
  contract_deploy: 'Contract deploy (unknown wasm)',
  failed: 'Failed transaction',
  other: 'Other',
});

export const STATUS_HELP = Object.freeze({
  matched: 'the receipt matches the ledger: same transaction hash, asset contract, recipient and amount in stroops',
  not_found: 'the receipt references a transaction hash that has not been indexed',
  failed_on_chain: 'the receipt references a transaction that failed on-chain',
  amount_mismatch: 'the receipt amount differs from the SAC transfer amount on the ledger',
  recipient_mismatch: 'the transaction has no SAC transfer to the receipt merchant',
  asset_mismatch: 'the SAC transfer is in a different asset contract than the receipt',
  payer_mismatch: 'the payer named in the receipt did not send the SAC transfer',
  duplicate_reference: 'an earlier receipt already claims this transaction hash',
  unreported: 'a SAC transfer to a watched merchant that no receipt references',
  session_settled: 'the reported session total equals the amount withdrawn when the channel closed',
  session_total_mismatch: 'the reported session total differs from the amount withdrawn when the channel closed',
  refundable_channel: "the channel is still open after the contract's refund waiting period; the funder can reclaim the locked balance",
  stale_channel: 'the channel has been open longer than the configured age threshold',
  session_open: 'the channel is open and inside its refund waiting period',
});

export const ORIGIN_HELP = Object.freeze({
  recorded: 'recorded: real historical testnet transactions loaded from the committed files in docs/spike-raw/',
  synthetic: 'synthetic: real testnet transactions and receipts created by npm run traffic, including fault-injection cases',
  live: 'live: transactions indexed from the Stellar RPC by the poller',
});

// Reconciliation status that best describes a payment row (receipt results win over ledger-only and channel results).
const RECON_PRIORITY = ['amount_mismatch', 'payer_mismatch', 'recipient_mismatch', 'asset_mismatch', 'failed_on_chain', 'matched', 'duplicate_reference', 'unreported'];
/**
 * Map tx hash -> { status, subjectType, subjectId } from reconciliation rows.
 * Receipts referencing a tx hash, ledger-only "tx" results, and channel results for the channel's open/close tx.
 */
export function reconciliationByTx(reconRows, receiptsById, channels = []) {
  const out = new Map();
  const consider = (hash, row) => {
    if (!hash) return;
    const cur = out.get(hash);
    const rank = (s) => { const i = RECON_PRIORITY.indexOf(s); return i < 0 ? RECON_PRIORITY.length : i; };
    if (!cur || rank(row.status) < rank(cur.status)) out.set(hash, { status: row.status, subjectType: row.subject_type, subjectId: row.subject_id });
  };
  const channelById = new Map(channels.map((c) => [c.contract_id, c]));
  for (const r of reconRows) {
    if (r.subject_type === 'receipt') {
      const rc = receiptsById.get(r.subject_id);
      if (rc && rc.protocol !== 'mpp-session') consider(rc.reference, r);
    } else if (r.subject_type === 'tx') {
      consider(r.subject_id.slice(0, 64), r);
    } else if (r.subject_type === 'channel') {
      const c = channelById.get(r.subject_id);
      if (c) { consider(c.open_tx, r); consider(c.close_tx, r); }
    }
  }
  return out;
}

/** RFC 4180 CSV with spreadsheet formula-injection protection (cells starting with = + - @ tab CR are prefixed). */
export function toCsv(columns, rows) {
  const cell = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.map(cell).join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))].join('\r\n') + '\r\n';
}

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

// "Settled": funds that reached a payee. Channel opens are deposits that stay locked in the channel; what the payee
// received from a channel is the amount withdrawn at close. Shared by the Overview KPI (src/overview.js) and the
// tier summary below, so the two always agree.
export const SETTLED_CLASSES = Object.freeze(['transfer', 'mpp_charge', 'x402', 'mpp_channel_close']);
export const isSettledPayment = (p) => SETTLED_CLASSES.includes(p.effectiveClass) && !!p.asset && !!p.amount;

const TIER_ORDER = ['confirmed', 'probable', 'structural', 'unclassified'];
// Row label for a tier split by whether the amount is settled. Structural rows are channel closes (settled) and
// channel opens (deposited, locked in the channel).
const splitLabel = (tier, settled) => (tier === 'structural'
  ? (settled ? 'channel closes: settled (withdrawn to the payee)' : 'channel opens: deposited (locked in the channel)')
  : (settled ? 'settled' : 'not settled (failed, deploy or other)'));
export const TIER_SUMMARY_NOTE = 'Settled rows add up to the Settled volume KPI on the Overview (time range All). Channel deposits are not settled: they stay locked in the channel, and only the amount withdrawn at close reaches the payee.';

/**
 * Per-asset payment counts and totals by effectiveTier (never summed across assets). Input: paymentView objects.
 * `byTier` is the plain split. `rows` splits each tier into settled and not-settled amounts, and `settled` is the sum
 * of the settled rows, which equals the Settled volume KPI for the same payments.
 */
export function paymentSummary(payments) {
  const perAsset = new Map();
  let withoutAsset = 0;
  const add = (o, p) => { o.count++; if (p.amount) o.total += BigInt(p.amount.baseUnits); };
  for (const p of payments) {
    if (!p.asset) {
      withoutAsset++;
      continue;
    }
    const k = `${p.asset.key.chain}:${p.asset.key.network}:${p.asset.key.assetId}`;
    if (!perAsset.has(k)) perAsset.set(k, { asset: p.asset, byTier: {}, split: new Map(), settled: { count: 0, total: 0n }, notSettled: { count: 0, total: 0n } });
    const a = perAsset.get(k);
    add((a.byTier[p.effectiveTier] ||= { count: 0, total: 0n }), p);
    const settled = isSettledPayment(p);
    const sk = `${p.effectiveTier}:${settled}`;
    if (!a.split.has(sk)) a.split.set(sk, { tier: p.effectiveTier, settled, count: 0, total: 0n });
    add(a.split.get(sk), p);
    add(settled ? a.settled : a.notSettled, p);
  }
  const view = (v, asset) => ({ count: v.count, total: amountView(v.total.toString(), asset) });
  return {
    assets: [...perAsset.values()].map(({ asset, byTier, split, settled, notSettled }) => ({
      asset,
      byTier: Object.fromEntries(Object.entries(byTier).map(([tier, v]) => [tier, view(v, asset)])),
      rows: [...split.values()]
        .sort((x, y) => TIER_ORDER.indexOf(x.tier) - TIER_ORDER.indexOf(y.tier) || Number(y.settled) - Number(x.settled))
        .map((r) => ({ tier: r.tier, settled: r.settled, label: splitLabel(r.tier, r.settled), ...view(r, asset) })),
      settled: view(settled, asset),
      notSettled: view(notSettled, asset),
    })),
    withoutAsset,
    note: TIER_SUMMARY_NOTE,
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

export function paymentView(p, receiptsById = new Map(), reconByTx = new Map()) {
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
    reconciliation: reconByTx.get(p.tx_hash) ? { ...reconByTx.get(p.tx_hash), help: STATUS_HELP[reconByTx.get(p.tx_hash).status] ?? null } : null,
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
