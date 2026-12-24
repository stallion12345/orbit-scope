// API views: turn database rows into the JSON the API returns. Pure functions.
import { assetRegistry } from './assets.js';
import { formatAmount } from './amount.js';

export const TESTNET_NOTICE = 'Testnet XLM, no monetary value';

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
  return {
    txHash: p.tx_hash,
    explorer: `https://stellar.expert/explorer/testnet/tx/${p.tx_hash}`,
    ledger: p.ledger,
    closedAt: p.closed_at,
    class: p.class,
    tier: p.tier,
    effectiveClass: effectiveClass(p, receipt),
    effectiveTier: effectiveTier(p),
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

export function channelView(c) {
  const asset = c.token ? safeAsset('stellar', 'testnet', c.token) : null;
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
