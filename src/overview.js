// Overview numbers for the dashboard. Pure functions over API views (src/views.js); no I/O, no clock unless passed in.
// Every number is computed from stored data. Amounts are integer base units (BigInt), formatted per asset, and
// never summed across assets.
import { amountView, CLASS_LABELS } from './views.js';

// "Settled volume": funds that reached a payee in a registered asset.
//  - transfer / mpp_charge / x402: the single SAC transfer amount, payer -> payee
//  - mpp_channel_close: the amount withdrawn to the recipient at close (the channel funder is the payer)
// Excluded: mpp_channel_open (the deposit is locked in the channel, not settled), failed, other, contract_deploy.
export const SETTLED_CLASSES = Object.freeze(['transfer', 'mpp_charge', 'x402', 'mpp_channel_close']);
// Payments a receipt can confirm (a single SAC transfer referenced by its transaction hash).
export const CONFIRMABLE_CLASSES = Object.freeze(['transfer', 'mpp_charge', 'x402']);
export const SETTLED_DEFINITION = 'Settled volume: SAC transfers to a payee (transfers, x402 settlements, MPP charges) plus amounts withdrawn when a channel closed. Channel deposits are excluded because they stay locked in the channel. One value per asset; assets are never added together.';

const assetKey = (a) => `${a.key.chain}:${a.key.network}:${a.key.assetId}`;
const isSettled = (p) => SETTLED_CLASSES.includes(p.effectiveClass) && p.asset && p.amount;

/** One entry per asset: { asset, count, total } */
export function settledVolume(payments) {
  const per = new Map();
  for (const p of payments) {
    if (!isSettled(p)) continue;
    const k = assetKey(p.asset);
    const e = per.get(k) ?? { asset: p.asset, count: 0, total: 0n };
    e.count++;
    e.total += BigInt(p.amount.baseUnits);
    per.set(k, e);
  }
  return [...per.values()].map((e) => ({ asset: e.asset, count: e.count, total: amountView(e.total.toString(), e.asset) }));
}

export function confirmedByReceipt(payments) {
  const eligible = payments.filter((p) => CONFIRMABLE_CLASSES.includes(p.effectiveClass));
  return { confirmed: eligible.filter((p) => p.effectiveTier === 'confirmed').length, eligible: eligible.length };
}

/** Counts by effectiveClass (real counts only), largest first. */
export function activityByClass(payments) {
  const counts = new Map();
  for (const p of payments) counts.set(p.effectiveClass, (counts.get(p.effectiveClass) ?? 0) + 1);
  const total = payments.length;
  return {
    total,
    classes: [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      .map(([cls, count]) => ({ class: cls, label: CLASS_LABELS[cls] ?? cls, count })),
    footnote: 'Counts of indexed transactions. MPP session requests are paid off-chain with signed commitments; only the channel open and close appear on-chain, so request-level activity is known only from merchant-reported receipts.',
  };
}

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
/**
 * Settled volume over time, per asset. Only shown when the asset has at least `minPayments` settled payments
 * spread over at least `minBuckets` non-empty buckets. Buckets are contiguous UTC hours (span <= 48 h) or days;
 * empty buckets are real zeros. Nothing is interpolated or smoothed.
 */
export function volumeOverTime(payments, { minPayments = 8, minBuckets = 3 } = {}) {
  const per = new Map();
  for (const p of payments) {
    if (!isSettled(p) || !p.closedAt) continue;
    const k = assetKey(p.asset);
    if (!per.has(k)) per.set(k, { asset: p.asset, items: [] });
    per.get(k).items.push({ t: Date.parse(p.closedAt), amount: BigInt(p.amount.baseUnits) });
  }
  return [...per.values()].map(({ asset, items }) => {
    const ts = items.map((i) => i.t);
    const min = Math.min(...ts);
    const max = Math.max(...ts);
    const unit = max - min <= 48 * HOUR ? 'hour' : 'day';
    const size = unit === 'hour' ? HOUR : DAY;
    const first = Math.floor(min / size) * size;
    const last = Math.floor(max / size) * size;
    const buckets = [];
    for (let s = first; s <= last; s += size) buckets.push({ start: s, total: 0n, count: 0 });
    for (const i of items) {
      const b = buckets[Math.floor((i.t - first) / size)];
      b.total += i.amount;
      b.count++;
    }
    const nonEmpty = buckets.filter((b) => b.count > 0).length;
    const base = { asset, unit, payments: items.length, nonEmptyBuckets: nonEmpty };
    if (items.length < minPayments || nonEmpty < minBuckets) {
      return { ...base, available: false, reason: `needs at least ${minPayments} settled payments in at least ${minBuckets} ${unit} buckets; this asset has ${items.length} in ${nonEmpty}` };
    }
    const peak = buckets.reduce((m, b) => (b.total > m ? b.total : m), 0n);
    return {
      ...base,
      available: true,
      buckets: buckets.map((b) => ({
        start: new Date(b.start).toISOString(),
        count: b.count,
        total: amountView(b.total.toString(), asset),
        // bar height as a fraction of the peak bucket (geometry only; computed from integers)
        fraction: peak === 0n ? 0 : Number((b.total * 10000n) / peak) / 10000,
      })),
      peak: amountView(peak.toString(), asset),
    };
  });
}

/** Latest indexed transactions (by ledger, newest first). `rows` are raw_tx rows; `byHash` payment views. */
export function recentActivity(rows, byHash, limit = 8) {
  return [...rows].sort((a, b) => b.ledger - a.ledger || (a.hash < b.hash ? 1 : -1)).slice(0, limit).map((r) => {
    const p = byHash.get(r.hash);
    return {
      txHash: r.hash, ledger: r.ledger, closedAt: r.closed_at, origin: r.origin,
      label: p?.label ?? 'Not derived yet', effectiveTier: p?.effectiveTier ?? null, amount: p?.amount ?? null, asset: p?.asset ?? null,
      explorer: p?.explorer ?? `https://stellar.expert/explorer/testnet/tx/${r.hash}`,
    };
  });
}

/**
 * Top payers per asset by settled volume. For a channel close the payer is the channel funder, not the contract.
 * `labels` maps address -> label from config/labels.json (shown as "label (local config)").
 */
export function topPayers(payments, channels, labels = new Map(), limit = 5) {
  const funder = new Map(channels.map((c) => [c.contract_id, c.from_address]));
  const per = new Map();
  for (const p of payments) {
    if (!isSettled(p)) continue;
    const payer = p.effectiveClass === 'mpp_channel_close' ? funder.get(p.payer) ?? p.payer : p.payer;
    if (!payer) continue;
    const k = assetKey(p.asset);
    if (!per.has(k)) per.set(k, { asset: p.asset, payers: new Map() });
    const m = per.get(k).payers;
    const e = m.get(payer) ?? { total: 0n, count: 0 };
    e.total += BigInt(p.amount.baseUnits);
    e.count++;
    m.set(payer, e);
  }
  return [...per.values()].map(({ asset, payers }) => ({
    asset,
    payers: [...payers.entries()].sort((a, b) => (b[1].total > a[1].total ? 1 : b[1].total < a[1].total ? -1 : a[0] < b[0] ? -1 : 1)).slice(0, limit)
      .map(([address, e]) => ({ address, label: labels.get(address) ?? null, count: e.count, total: amountView(e.total.toString(), asset) })),
  }));
}

/** Everything the Overview page shows. */
export function buildOverview({ payments, rawRows, channels, reconRows, labels, attentionCount }) {
  const byHash = new Map(payments.map((p) => [p.txHash, p]));
  return {
    kpis: {
      settledVolume: settledVolume(payments),
      settledDefinition: SETTLED_DEFINITION,
      transactionsIndexed: rawRows.length,
      confirmedByReceipt: confirmedByReceipt(payments),
      openExceptions: attentionCount,
      reconciliationResults: reconRows.length,
    },
    activityByClass: activityByClass(payments),
    volumeOverTime: volumeOverTime(payments),
    recentActivity: recentActivity(rawRows, byHash),
    topPayers: topPayers(payments, channels, labels),
  };
}
