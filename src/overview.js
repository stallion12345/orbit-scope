// Overview numbers for the dashboard. Pure functions over API views (src/views.js); no I/O. `now` is an input.
// Every number is computed from stored data. Amounts are integer base units (BigInt), formatted per asset, and
// never summed across assets. Sparklines and deltas are returned only when the data is sufficient; otherwise null,
// and the dashboard renders nothing for them.
import { amountView, CLASS_LABELS, SETTLED_CLASSES, isSettledPayment } from './views.js';

// "Settled volume": funds that reached a payee in a registered asset.
//  - transfer / mpp_charge / x402: the single SAC transfer amount, payer -> payee
//  - mpp_channel_close: the amount withdrawn to the recipient at close (the channel funder is the payer)
// Excluded: mpp_channel_open (the deposit is locked in the channel, not settled), failed, other, contract_deploy.
// SETTLED_CLASSES lives in views.js so the tier summary on the Reconciliation page uses the same rule.
export { SETTLED_CLASSES };
// Payments a receipt can confirm (a single SAC transfer referenced by its transaction hash).
export const CONFIRMABLE_CLASSES = Object.freeze(['transfer', 'mpp_charge', 'x402']);
export const SETTLED_DEFINITION = 'Settled volume: SAC transfers to a payee (transfers, x402 settlements, MPP charges) plus amounts withdrawn when a channel closed. Channel deposits are excluded because they stay locked in the channel. One value per asset; assets are never added together.';
// Receipt reconciliation results that count as "matched": the receipt agrees with the ledger.
export const RECEIPT_MATCHED_STATUSES = Object.freeze(['matched', 'session_settled']);

export const SPARKLINE_MIN_BUCKETS = 6; // non-empty buckets needed before a sparkline is drawn
export const DELTA_MIN_PREVIOUS_PAYMENTS = 5; // payments needed in the previous period before a delta is shown
export const MAX_BUCKETS = 1000;

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
export const RANGES = Object.freeze({ all: null, '24h': 24 * HOUR, '7d': 7 * DAY });
export const UNITS = Object.freeze(['auto', 'hour', 'day']);

/** 'all' | '24h' | '7d' -> period length in ms (null for all). Throws on anything else. */
export function rangeMs(since) {
  if (!Object.hasOwn(RANGES, since)) throw new RangeError(`since must be one of ${Object.keys(RANGES).join(', ')}`);
  return RANGES[since];
}
export function checkUnit(unit) {
  if (!UNITS.includes(unit)) throw new RangeError(`unit must be one of ${UNITS.join(', ')}`);
  return unit;
}

const assetKey = (a) => `${a.key.chain}:${a.key.network}:${a.key.assetId}`;
const isSettled = isSettledPayment;
const frac = (v, peak) => (peak === 0n ? 0 : Number((v * 10000n) / peak) / 10000);
const chooseUnit = (ts) => (Math.max(...ts) - Math.min(...ts) <= 48 * HOUR ? 'hour' : 'day');

/**
 * Contiguous UTC buckets from the first to the last item. items: [{ t: ms, value: bigint }].
 * Empty buckets are real zeros. Returns null if there would be more than MAX_BUCKETS buckets.
 */
export function bucketize(items, unit) {
  if (!items.length) return [];
  const size = unit === 'hour' ? HOUR : DAY;
  const first = Math.floor(Math.min(...items.map((i) => i.t)) / size) * size;
  const last = Math.floor(Math.max(...items.map((i) => i.t)) / size) * size;
  const n = (last - first) / size + 1;
  if (n > MAX_BUCKETS) return null;
  const buckets = Array.from({ length: n }, (_, k) => ({ start: first + k * size, total: 0n, count: 0 }));
  for (const i of items) {
    const b = buckets[Math.floor((i.t - first) / size)];
    b.total += i.value;
    b.count++;
  }
  return buckets;
}

/** Sparkline geometry, or null unless at least SPARKLINE_MIN_BUCKETS buckets hold real data. */
export function sparkline(buckets) {
  if (!buckets) return null;
  const nonEmpty = buckets.filter((b) => b.count > 0).length;
  if (nonEmpty < SPARKLINE_MIN_BUCKETS) return null;
  const peak = buckets.reduce((m, b) => (b.total > m ? b.total : m), 0n);
  return { buckets: buckets.length, nonEmpty, fractions: buckets.map((b) => frac(b.total, peak)) };
}

/**
 * Change versus the previous period of the same length, or null unless a period is selected and the previous
 * period has at least DELTA_MIN_PREVIOUS_PAYMENTS payments. Totals are BigInt.
 */
export function delta({ periodMs, previousCount, currentTotal, previousTotal }) {
  if (!periodMs || previousCount < DELTA_MIN_PREVIOUS_PAYMENTS) return null;
  const diff = currentTotal - previousTotal;
  return { sign: diff > 0n ? '+' : diff < 0n ? '-' : '', abs: diff < 0n ? -diff : diff, previousCount };
}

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

/**
 * Settled volume over time, per asset. Only shown when the asset has at least `minPayments` settled payments
 * spread over at least `minBuckets` non-empty buckets. Buckets are contiguous UTC hours or days ('auto' picks hours
 * for spans up to 48 h); empty buckets are real zeros. Nothing is interpolated or smoothed.
 */
export function volumeOverTime(payments, { minPayments = 8, minBuckets = 3, unit = 'auto' } = {}) {
  const per = new Map();
  for (const p of payments) {
    if (!isSettled(p) || !p.closedAt) continue;
    const k = assetKey(p.asset);
    if (!per.has(k)) per.set(k, { asset: p.asset, items: [] });
    per.get(k).items.push({ t: Date.parse(p.closedAt), value: BigInt(p.amount.baseUnits) });
  }
  return [...per.values()].map(({ asset, items }) => {
    const u = unit === 'auto' ? chooseUnit(items.map((i) => i.t)) : unit;
    const buckets = bucketize(items, u);
    if (!buckets) {
      return { asset, unit: u, payments: items.length, nonEmptyBuckets: 0, available: false, reason: `the range spans more than ${MAX_BUCKETS} ${u} buckets; choose a larger bucket` };
    }
    const nonEmpty = buckets.filter((b) => b.count > 0).length;
    const base = { asset, unit: u, payments: items.length, nonEmptyBuckets: nonEmpty };
    if (items.length < minPayments || nonEmpty < minBuckets) {
      return { ...base, available: false, reason: `needs at least ${minPayments} settled payments in at least ${minBuckets} ${u} buckets; this asset has ${items.length} in ${nonEmpty}` };
    }
    const peak = buckets.reduce((m, b) => (b.total > m ? b.total : m), 0n);
    return {
      ...base,
      available: true,
      buckets: buckets.map((b) => ({
        start: new Date(b.start).toISOString(),
        count: b.count,
        total: amountView(b.total.toString(), asset),
        fraction: frac(b.total, peak), // bar height relative to the peak bucket (geometry only)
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

// For a channel close the payer is the channel funder, not the contract.
const payerOf = (p, funder) => (p.effectiveClass === 'mpp_channel_close' ? funder.get(p.payer) ?? p.payer : p.payer);

/**
 * Top payers per asset by settled volume. `fraction` is the payer's total relative to the top payer of that asset
 * (bar geometry). `labels` maps address -> label from config/labels.json (shown as "label (local config)").
 */
export function topPayers(payments, channels, labels = new Map(), limit = 5) {
  const funder = new Map(channels.map((c) => [c.contract_id, c.from_address]));
  const per = new Map();
  for (const p of payments) {
    if (!isSettled(p)) continue;
    const payer = payerOf(p, funder);
    if (!payer) continue;
    const k = assetKey(p.asset);
    if (!per.has(k)) per.set(k, { asset: p.asset, payers: new Map() });
    const m = per.get(k).payers;
    const e = m.get(payer) ?? { total: 0n, count: 0 };
    e.total += BigInt(p.amount.baseUnits);
    e.count++;
    m.set(payer, e);
  }
  return [...per.values()].map(({ asset, payers }) => {
    const ranked = [...payers.entries()].sort((a, b) => (b[1].total > a[1].total ? 1 : b[1].total < a[1].total ? -1 : a[0] < b[0] ? -1 : 1)).slice(0, limit);
    const top = ranked.length ? ranked[0][1].total : 0n;
    return {
      asset,
      payers: ranked.map(([address, e]) => ({ address, label: labels.get(address) ?? null, count: e.count, total: amountView(e.total.toString(), asset), fraction: frac(e.total, top) })),
    };
  });
}

export function uniquePayers(payments, channels) {
  const funder = new Map(channels.map((c) => [c.contract_id, c.from_address]));
  return new Set(payments.filter(isSettled).map((p) => payerOf(p, funder)).filter(Boolean)).size;
}

/** n of m receipt reconciliation results matched the ledger. */
export function receiptMatchRate(receiptRows) {
  const total = receiptRows.length;
  const matched = receiptRows.filter((r) => RECEIPT_MATCHED_STATUSES.includes(r.status)).length;
  return { matched, total, percent: total ? Math.round((matched * 100) / total) : null };
}

const pct = (n, total) => (total ? Math.round((n * 100) / total) : null);

/**
 * Receipt results split by kind. Payment receipts (mpp-charge, x402) reference one transaction and count when
 * 'matched'. Session receipts (mpp-session) reference a channel and count when 'session_settled'. The protocol comes
 * from the stored receipt (or the result's evidence); a result whose protocol is unknown is counted as a payment receipt.
 */
export function receiptBreakdown(receiptRows, receiptsById = new Map()) {
  const isSession = (r) => (receiptsById.get(r.subject_id)?.protocol ?? r.evidence?.protocol) === 'mpp-session';
  const session = receiptRows.filter(isSession);
  const payment = receiptRows.filter((r) => !isSession(r));
  const matched = payment.filter((r) => r.status === 'matched').length;
  const settled = session.filter((r) => r.status === 'session_settled').length;
  return {
    payment: { matched, total: payment.length, percent: pct(matched, payment.length) },
    session: { settled, total: session.length, percent: pct(settled, session.length) },
  };
}

/**
 * Everything the Overview page shows.
 * `since` ('all' | '24h' | '7d') filters by ledger close time (receipts by reported time); `unit` picks the buckets.
 */
export function buildOverview({ payments, rawRows, channels, reconRows, receiptsById = new Map(), labels, attentionCount, now = Date.now(), since = 'all', unit = 'auto' }) {
  const period = rangeMs(since);
  checkUnit(unit);
  const from = period ? now - period : null;
  const at = (iso) => (iso ? Date.parse(iso) : NaN);
  const inCur = (iso) => period === null || at(iso) >= from;
  const inPrev = (iso) => period !== null && at(iso) >= from - period && at(iso) < from;

  const cur = payments.filter((p) => inCur(p.closedAt));
  const prev = payments.filter((p) => inPrev(p.closedAt));
  const rows = rawRows.filter((r) => inCur(r.closed_at));
  const prevRows = rawRows.filter((r) => inPrev(r.closed_at));
  const byHash = new Map(payments.map((p) => [p.txHash, p]));
  const unitFor = (ts) => (unit === 'auto' ? (ts.length ? chooseUnit(ts) : 'hour') : unit);

  const volume = settledVolume(cur).map((v) => {
    const same = (p) => isSettled(p) && assetKey(p.asset) === assetKey(v.asset);
    const items = cur.filter(same).filter((p) => p.closedAt).map((p) => ({ t: at(p.closedAt), value: BigInt(p.amount.baseUnits) }));
    const u = unitFor(items.map((i) => i.t));
    const sp = sparkline(bucketize(items, u));
    const prevSame = prev.filter(same);
    const d = delta({ periodMs: period, previousCount: prevSame.length, currentTotal: BigInt(v.total.baseUnits), previousTotal: prevSame.reduce((s, p) => s + BigInt(p.amount.baseUnits), 0n) });
    return { ...v, sparkline: sp && { ...sp, unit: u }, delta: d && { sign: d.sign, abs: amountView(d.abs.toString(), v.asset), previousCount: d.previousCount, period: since } };
  });

  const txItems = rows.filter((r) => r.closed_at).map((r) => ({ t: at(r.closed_at), value: 1n }));
  const txUnit = unitFor(txItems.map((i) => i.t));
  const txSpark = sparkline(bucketize(txItems, txUnit));
  // The rule counts settled payments in the previous period (channel opens and other non-payments do not count).
  const txDelta = delta({ periodMs: period, previousCount: prev.filter(isSettled).length, currentTotal: BigInt(rows.length), previousTotal: BigInt(prevRows.length) });

  const receiptRows = reconRows.filter((r) => r.subject_type === 'receipt' && (period === null || inCur(receiptsById.get(r.subject_id)?.reported_at)));

  return {
    range: { since, from: from === null ? null : new Date(from).toISOString(), to: new Date(now).toISOString() },
    kpis: {
      settledVolume: volume,
      settledDefinition: SETTLED_DEFINITION,
      transactionsIndexed: rows.length,
      transactionsIndexedTrend: {
        sparkline: txSpark && { ...txSpark, unit: txUnit },
        delta: txDelta && { sign: txDelta.sign, abs: Number(txDelta.abs), previousCount: txDelta.previousCount, period: since },
      },
      uniquePayers: uniquePayers(cur, channels),
      reconciliation: receiptMatchRate(receiptRows),
      receipts: receiptBreakdown(receiptRows, receiptsById),
      confirmedByReceipt: confirmedByReceipt(cur),
      openExceptions: attentionCount,
      reconciliationResults: reconRows.length,
    },
    activityByClass: activityByClass(cur),
    volumeOverTime: volumeOverTime(cur, { unit }),
    recentActivity: recentActivity(rows, byHash),
    topPayers: topPayers(cur, channels, labels),
  };
}
