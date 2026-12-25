// OrbitScope dashboard. Plain ES module, no framework, no build step, no external assets.
// Every value from the API is inserted with textContent / setAttribute (never innerHTML): receipts are untrusted input.
// Amounts arrive pre-formatted by the server (formatAmount + asset registry); this file does no money math.
// Charts are drawn from server-computed counts and fractions only.

const $ = (id) => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  setAttrs(n, attrs);
  append(n, children);
  return n;
}
function svg(tag, attrs = {}, ...children) {
  const n = document.createElementNS(SVG_NS, tag);
  setAttrs(n, attrs);
  append(n, children);
  return n;
}
function setAttrs(n, attrs) {
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') n.setAttribute('class', v);
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : String(v));
  }
}
function append(n, children) {
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
}

async function getJson(path) {
  let res;
  try {
    res = await fetch(path, { headers: { accept: 'application/json' } });
  } catch {
    throw new Error('the server is not reachable. Is `npm start` still running?');
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* non-JSON error body */
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}${body?.error ? `: ${body.error}` : ''}`);
  return body;
}

function showError(container, what, err, colspan) {
  const msg = `Could not load ${what}: ${err.message}`;
  container.replaceChildren(colspan ? el('tr', {}, el('td', { colspan, class: 'error', role: 'alert', text: msg })) : el('p', { class: 'error', role: 'alert', text: msg }));
}

// ---------- formatting helpers (display only) ----------
const short = (s, n = 4) => (typeof s === 'string' && s.length > 2 * n + 3 ? `${s.slice(0, n)}…${s.slice(-n)}` : s ?? '—');
const utc = (iso) => (iso ? `${iso.slice(0, 10)} ${iso.slice(11, 19)}` : '—');
const rtf = typeof Intl !== 'undefined' && Intl.RelativeTimeFormat ? new Intl.RelativeTimeFormat('en', { numeric: 'auto' }) : null;
function relative(iso) {
  if (!iso || !rtf) return '';
  const diff = (Date.parse(iso) - Date.now()) / 1000;
  const steps = [[60, 'second'], [60, 'minute'], [24, 'hour'], [30, 'day'], [12, 'month'], [Infinity, 'year']];
  let v = diff;
  for (const [size, unit] of steps) {
    if (Math.abs(v) < size) return rtf.format(Math.round(v), unit);
    v /= size;
  }
  return '';
}
// Recorded (offline demo) data is old by design, so "10 hours ago" would mislead: outside live mode every time
// is an absolute UTC stamp (YYYY-MM-DD HH:mm UTC) and relative times are not shown at all.
const isLive = () => health?.mode === 'live';
const stamp = (iso) => (!iso ? '—' : isLive() ? `${utc(iso)} UTC` : `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`);
const ago = (iso) => (isLive() ? relative(iso) : '');
const extLink = (href, text, what = 'stellar.expert') => (href ? el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text, el('span', { class: 'visually-hidden', text: ` (opens ${what})` })) : '—');

function copyButton(value, what) {
  const btn = el('button', { type: 'button', class: 'btn btn-small', 'aria-label': `Copy ${what} ${value}`, text: 'Copy' });
  btn.addEventListener('click', async (ev) => {
    ev.stopPropagation();
    let ok = false;
    try {
      await navigator.clipboard.writeText(value);
      ok = true;
    } catch {
      ok = false;
    }
    btn.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
  });
  return btn;
}
const addr = (a, what = 'address') => (a ? el('span', { class: 'addr' }, el('span', { class: 'mono', title: a, text: short(a) }), copyButton(a, what)) : '—');

const TIER_CLASS = { confirmed: 'tier-confirmed', probable: 'tier-probable', structural: 'tier-structural', unclassified: 'tier-unclassified' };
const STATUS_CLASS = {
  matched: 'st-ok', session_settled: 'st-ok', session_open: 'st-info', unreported: 'st-warn', refundable_channel: 'st-warn',
  stale_channel: 'st-warn', duplicate_reference: 'st-bad', amount_mismatch: 'st-bad', payer_mismatch: 'st-bad',
  recipient_mismatch: 'st-bad', asset_mismatch: 'st-bad', not_found: 'st-bad', failed_on_chain: 'st-bad', session_total_mismatch: 'st-bad',
};
const statusLabel = (s) => s.replace(/_/g, ' ');

let meta = null;
let health = null;
const tierBadge = (tier) => el('span', { class: `badge ${TIER_CLASS[tier] ?? 'tier-unclassified'}`, tabindex: 0, 'data-help': meta?.tierHelp?.[tier] ?? tier, 'aria-label': `Tier ${meta?.tierHelp?.[tier] ?? tier}` }, tier);
const statusBadge = (status, help) => {
  const h = help ?? meta?.statusHelp?.[status] ?? status;
  return el('span', { class: `badge ${STATUS_CLASS[status] ?? 'st-neutral'}`, tabindex: 0, 'data-help': h, 'aria-label': `${statusLabel(status)}: ${h}` }, statusLabel(status));
};
const classBadge = (p) => el('span', { class: 'badge cls', text: p.label });
const originBadge = (o) => el('span', { class: 'badge origin', tabindex: 0, 'data-help': meta?.originHelp?.[o] ?? o, 'aria-label': `Origin ${meta?.originHelp?.[o] ?? o}`, text: o });
const assetTag = (asset) => (asset ? el('span', { class: 'mono', title: `${asset.displayName}: SAC contract ${asset.key.assetId}`, text: asset.symbol }) : null);

// ---------- theme ----------
const THEME_KEY = 'orbitscope-theme';
function readTheme() {
  const q = new URLSearchParams(location.search).get('theme');
  if (q === 'light' || q === 'dark') return q;
  try {
    const t = localStorage.getItem(THEME_KEY);
    if (t === 'light' || t === 'dark') return t;
  } catch {
    /* storage unavailable */
  }
  return 'dark';
}
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $('theme-label').textContent = `Theme: ${theme}`;
  $('theme-toggle').setAttribute('aria-pressed', theme === 'light' ? 'true' : 'false');
  $('theme-toggle').setAttribute('aria-label', `Theme: ${theme}. Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`);
}
function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    /* storage unavailable: theme lasts for this page only */
  }
}

// ---------- routing ----------
const PAGES = { overview: 'Overview', payments: 'Payments', channels: 'Channels', reconciliation: 'Reconciliation', methodology: 'Methodology' };
function route() {
  const m = location.hash.match(/^#\/([a-z]+)/);
  const page = m && PAGES[m[1]] ? m[1] : 'overview';
  for (const s of document.querySelectorAll('[data-page]')) s.hidden = s.dataset.page !== page;
  for (const a of document.querySelectorAll('[data-nav]')) {
    if (a.dataset.nav === page) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  $('page-title').textContent = PAGES[page];
  document.title = `${PAGES[page]} · OrbitScope`;
  return page;
}

// ---------- header and sidebar ----------
async function loadHealth() {
  try {
    health = await getJson('/api/health');
    const t = health.origins.transactions;
    const r = health.origins.receipts;
    const chip = $('provenance');
    chip.textContent = `${t.recorded} recorded, ${t.synthetic} synthetic, ${t.live} live`;
    const help = [
      `Indexed transactions by data origin. Receipts: ${r.recorded} recorded, ${r.synthetic} synthetic, ${r.live} live.`,
      health.originHelp.recorded, health.originHelp.synthetic, health.originHelp.live,
    ].join(' ');
    chip.setAttribute('data-help', help);
    chip.setAttribute('aria-label', `Data provenance: ${chip.textContent}. ${help}`);
  } catch (e) {
    $('provenance').textContent = 'Origins unavailable';
    $('provenance').setAttribute('data-help', e.message);
  }
}

async function loadNetwork() {
  const dl = $('network-details');
  try {
    const n = await getJson('/api/network');
    $('network-name').textContent = n.name;
    const note = $('network-note');
    note.hidden = true;
    const rows = [['Mode', n.mode === 'recorded' ? 'recorded data' : 'live']];
    let dot = 'status-dot';
    if (n.mode === 'recorded') {
      dot += ' dot-idle';
      if (n.ledgerRange?.min !== null && n.ledgerRange?.min !== undefined) rows.push(['Ledgers', `${n.ledgerRange.min} to ${n.ledgerRange.max}`]);
      else rows.push(['Ledgers', 'none loaded']);
    } else if (n.source === 'rpc') {
      rows.push(['Latest ledger', String(n.latestLedger)]);
      if (n.protocolVersion) rows.push(['Protocol', String(n.protocolVersion)]);
    } else {
      dot += ' dot-warn';
      rows.push(['Indexed to', n.latestLedger !== null && n.latestLedger !== undefined ? `ledger ${n.latestLedger}` : 'nothing yet']);
      note.textContent = n.summary; // "RPC unreachable (HTTP 403), showing last indexed ledger N"
      note.hidden = false;
    }
    $('network-dot').setAttribute('class', dot);
    dl.replaceChildren(...rows.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]));
  } catch (e) {
    // The dashboard server itself is unreachable; say so plainly.
    $('network-dot').setAttribute('class', 'status-dot dot-warn');
    dl.replaceChildren(el('dt', { text: 'Status' }), el('dd', { text: 'dashboard server unreachable' }));
    $('network-note').textContent = e.message;
    $('network-note').hidden = false;
  }
}

// ---------- overview ----------
const ICONS = {
  volume: 'M3 15l4-5 3 3 6-7M13 6h3v3',
  tx: 'M4 4h12v12H4zM4 8h12M8 4v12',
  payers: 'M7 9a3 3 0 100-6 3 3 0 000 6zM2 17c0-3 2.5-5 5-5s5 2 5 5M13 9a2.5 2.5 0 100-5M14 12c2 0 4 1.7 4 5',
  recon: 'M4 10l4 4 8-8M3 3h14v14H3z',
};
const iconChip = (kind, tone) => el('span', { class: `kpi-icon tone-${tone}`, 'aria-hidden': 'true' },
  svg('svg', { viewBox: '0 0 20 20', focusable: 'false' }, svg('path', { d: ICONS[kind] })));

// Sparkline from server fractions; only called when the server returned one (>= 6 real buckets).
function sparkSvg(s, label) {
  const W = 120; const H = 30;
  const n = s.fractions.length;
  const step = n > 1 ? W / (n - 1) : W;
  const pts = s.fractions.map((f, i) => `${(i * step).toFixed(1)},${(H - 2 - f * (H - 4)).toFixed(1)}`).join(' ');
  return svg('svg', { class: 'spark', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': `${label}: ${s.nonEmpty} of ${s.buckets} ${s.unit} buckets hold data` },
    svg('polyline', { points: pts, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6, 'vector-effect': 'non-scaling-stroke' }));
}
// Delta only when the server returned one (previous period of the same length with >= 5 payments).
function deltaLine(d, formatAbs) {
  if (!d) return null;
  const up = d.sign === '+';
  const word = d.sign === '' ? 'no change' : `${d.sign}${formatAbs(d.abs)}`;
  return el('p', { class: `delta ${up ? 'delta-up' : d.sign === '-' ? 'delta-down' : ''}`, text: `${word} vs previous ${d.period === '24h' ? '24 hours' : '7 days'} (${d.previousCount} payments)` });
}

function kpi({ label, value, sub, help, icon, tone, spark, delta }) {
  return el('article', { class: 'kpi' },
    el('div', { class: 'kpi-top' },
      el('div', {},
        el('p', { class: 'kpi-label' }, label, help ? el('span', { class: 'info', tabindex: 0, 'data-help': help, 'aria-label': `About ${label}: ${help}`, text: 'i' }) : null),
        el('p', { class: 'kpi-value', text: value }),
      ),
      icon ? iconChip(icon, tone) : null,
    ),
    sub ? el('p', { class: 'kpi-sub' }, sub) : null,
    delta ?? null,
    spark ?? null,
  );
}

let overviewCache = null;
function renderKpis(o) {
  const k = o.kpis;
  const cards = [];
  if (k.settledVolume.length === 0) cards.push(kpi({ label: 'Settled volume', value: 'None', sub: 'No settled SAC transfers in this range.', help: k.settledDefinition, icon: 'volume', tone: 'blue' }));
  for (const v of k.settledVolume) {
    cards.push(kpi({
      label: `Settled volume · ${v.asset.symbol}`, value: v.total.display, help: k.settledDefinition, icon: 'volume', tone: 'blue',
      sub: `${v.count} settled ${v.count === 1 ? 'payment' : 'payments'} in ${v.asset.symbol}`,
      delta: deltaLine(v.delta, (a) => a.display),
      spark: v.sparkline ? sparkSvg(v.sparkline, `${v.asset.symbol} settled volume trend`) : null,
    }));
  }
  const t = k.transactionsIndexedTrend;
  const range = o.range.since === 'all'
    ? (health && health.oldestStoredLedger !== null ? `ledgers ${health.oldestStoredLedger} to ${health.latestStoredLedger}` : 'nothing indexed yet')
    : `closed since ${stamp(o.range.from)}`;
  cards.push(kpi({ label: 'Transactions indexed', value: String(k.transactionsIndexed), sub: range, icon: 'tx', tone: 'purple',
    help: 'Raw transactions stored from the Stellar RPC or loaded from committed fixtures.',
    delta: deltaLine(t.delta, (a) => String(a)), spark: t.sparkline ? sparkSvg(t.sparkline, 'Transactions indexed trend') : null }));
  cards.push(kpi({ label: 'Unique payers', value: String(k.uniquePayers), sub: 'accounts that sent settled payments', icon: 'payers', tone: 'cyan',
    help: 'Distinct payer accounts across settled payments in this range. For a channel close the payer is the channel funder.' }));
  const { payment: pr, session: sr } = k.receipts;
  const exceptionsLink = el('a', { href: '#/reconciliation', text: `${k.openExceptions} open ${k.openExceptions === 1 ? 'exception' : 'exceptions'}` });
  cards.push(kpi({ label: 'Reconciliation', value: pr.total ? `${pr.matched} of ${pr.total}` : 'No payment receipts',
    sub: (pr.total || sr.total)
      ? el('span', { class: 'kpi-lines' },
        el('span', { text: pr.total ? `payment receipts matched (${pr.percent}%)` : 'no charge or x402 receipts' }),
        el('span', { text: sr.total ? `${sr.settled} of ${sr.total} session receipts settled` : 'no session receipts' }),
        exceptionsLink)
      : el('span', {}, 'No merchant receipts in this range. ', exceptionsLink),
    icon: 'recon', tone: 'amber',
    help: 'Payment receipts (MPP charge and x402) count when they match one transaction exactly. Session receipts count when the channel closed and the reported total was settled. Mismatched, duplicate and not-found receipts are exceptions.' }));
  $('kpis').replaceChildren(...cards);
}

function renderActivity(a) {
  const box = $('activity-chart');
  if (!a.total) {
    box.replaceChildren(el('p', { class: 'state', text: 'No indexed transactions yet.' }), el('p', { class: 'footnote', text: a.footnote }));
    return;
  }
  // Donut from real counts: each segment's length is count / total of a circle with circumference 100.
  const R = 15.9155;
  const chart = svg('svg', { class: 'donut', viewBox: '0 0 42 42', role: 'img', 'aria-label': `Activity by class, n = ${a.total}: ${a.classes.map((c) => `${c.label} ${c.count}`).join(', ')}` },
    svg('circle', { class: 'track', cx: 21, cy: 21, r: R, 'stroke-width': 6 }));
  let offset = 25; // start at 12 o'clock
  for (const c of a.classes) {
    const pct = (c.count / a.total) * 100;
    chart.append(svg('circle', { class: `seg c-${c.class}`, cx: 21, cy: 21, r: R, 'stroke-width': 6, 'stroke-dasharray': `${pct.toFixed(3)} ${(100 - pct).toFixed(3)}`, 'stroke-dashoffset': offset.toFixed(3) },
      svg('title', { text: `${c.label}: ${c.count} of ${a.total}` })));
    offset -= pct;
  }
  chart.append(svg('text', { class: 'center-n', x: 21, y: 22, 'text-anchor': 'middle', text: String(a.total) }), svg('text', { class: 'center-label', x: 21, y: 28, 'text-anchor': 'middle', text: 'transactions' }));
  const legend = el('ul', { class: 'legend' }, a.classes.map((c) => el('li', {},
    el('span', { class: `swatch c-${c.class}`, 'aria-hidden': 'true' }), el('span', { text: c.label }), el('span', { class: 'count', text: String(c.count) }))));
  box.replaceChildren(el('div', { class: 'donut-wrap' }, chart, legend), el('p', { class: 'note small', text: `n = ${a.total} indexed transactions` }), el('p', { class: 'footnote', text: a.footnote }));
}

let gradientSeq = 0;
function renderVolume(series) {
  const box = $('volume-chart');
  const symbol = $('volume-asset').value;
  const s = series.find((x) => x.asset.symbol === symbol);
  if (!s) {
    box.replaceChildren(el('p', { class: 'state', text: series.length ? `No settled ${symbol} payments in this range, so there is nothing to plot.` : 'No settled payments in this range, so there is nothing to plot.' }));
    return;
  }
  const head = el('h3', { text: `${s.asset.symbol} per ${s.unit} (UTC)` });
  if (!s.available) {
    box.replaceChildren(el('div', { class: 'chart-asset' }, head, el('p', { class: 'state', text: `Not enough data for a time series: ${s.reason}.` })));
    return;
  }
  const W = 640; const H = 220; const top = 22; const bottom = 28; const left = 8; const right = 8;
  const n = s.buckets.length;
  const slot = (W - left - right) / n;
  const barW = Math.max(3, Math.min(56, slot * 0.62));
  const plotH = H - top - bottom;
  const every = Math.max(1, Math.ceil(n / 8));
  const gid = `vol-grad-${++gradientSeq}`;
  const chart = svg('svg', { class: 'bars', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Settled ${s.asset.symbol} volume per ${s.unit}, ${s.payments} payments in ${n} buckets, peak ${s.peak.display}. Exact values are in the data table below.` },
    svg('defs', {}, svg('linearGradient', { id: gid, x1: 0, y1: 0, x2: 0, y2: 1 },
      svg('stop', { offset: '0%', class: 'stop-blue' }), svg('stop', { offset: '100%', class: 'stop-purple stop-fade' }))));
  for (const g of [0.25, 0.5, 0.75]) chart.append(svg('line', { class: 'grid', x1: left, x2: W - right, y1: (H - bottom - g * plotH).toFixed(1), y2: (H - bottom - g * plotH).toFixed(1) }));
  chart.append(svg('line', { class: 'axis', x1: left, x2: W - right, y1: H - bottom, y2: H - bottom }));
  s.buckets.forEach((b, i) => {
    const x = left + i * slot + (slot - barW) / 2;
    const h = b.fraction * plotH;
    if (h > 0) {
      chart.append(svg('rect', { class: 'bar', x: x.toFixed(2), y: (H - bottom - h).toFixed(2), width: barW.toFixed(2), height: h.toFixed(2), rx: 4, fill: `url(#${gid})` },
        svg('title', { text: `${stamp(b.start)}: ${b.total.display} in ${b.count} ${b.count === 1 ? 'payment' : 'payments'}` })));
    }
    if (i % every === 0) chart.append(svg('text', { class: 'tick', x: (x + barW / 2).toFixed(2), y: H - 9, 'text-anchor': 'middle', text: s.unit === 'hour' ? b.start.slice(11, 16) : b.start.slice(5, 10) }));
  });
  chart.append(svg('text', { class: 'value', x: left, y: 13, text: `peak ${s.peak.display}` }));
  const table = el('details', {}, el('summary', { text: 'Data table' }),
    el('div', { class: 'table-wrap', tabindex: 0, role: 'region', 'aria-label': `${s.asset.symbol} volume data` },
      el('table', { class: 'compact' },
        el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: 'Bucket start (UTC)' }), el('th', { scope: 'col', class: 'num', text: 'Payments' }), el('th', { scope: 'col', class: 'num', text: 'Settled' }))),
        el('tbody', {}, s.buckets.map((b) => el('tr', {}, el('td', { class: 'mono', text: stamp(b.start) }), el('td', { class: 'num', text: String(b.count) }), el('td', { class: 'num', text: b.total.display })))))));
  box.replaceChildren(el('div', { class: 'chart-asset' }, head, chart,
    el('p', { class: 'note small', text: `n = ${s.payments} settled payments in ${s.nonEmptyBuckets} of ${n} ${s.unit} buckets. Bars are bucket totals; empty buckets are zero; nothing is interpolated or smoothed.` }), table));
}

function renderFeed(items) {
  const live = health?.mode === 'live' && health?.poller?.running;
  $('live-pill').hidden = !live;
  const note = health?.mode === 'recorded'
    ? 'Recorded data. The poller is not running.'
    : live ? `Poller running; next ledger ${health.poller.cursorLedger}.` : `Poller not running${health?.poller?.lastUpdate ? `; last cursor update ${stamp(health.poller.lastUpdate)}` : ''}.`;
  $('activity-feed-note').textContent = `Latest indexed transactions by ledger. ${note}`;
  const list = $('activity-feed');
  if (!items.length) {
    list.replaceChildren(el('li', { class: 'state', text: 'No transactions indexed yet.' }));
    return;
  }
  list.replaceChildren(...items.map((a) => el('li', {},
    el('span', { class: 'what', text: a.label }),
    el('span', { class: 'amt', text: a.amount?.display ?? '—' }),
    el('span', { class: 'meta' },
      el('span', { text: `ledger ${a.ledger}` }),
      a.closedAt ? (isLive() ? el('span', { title: stamp(a.closedAt), text: ago(a.closedAt) || stamp(a.closedAt) }) : el('span', { class: 'mono', text: stamp(a.closedAt) })) : null,
      originBadge(a.origin),
      extLink(a.explorer, short(a.txHash, 6)),
    ),
  )));
}

function renderTopPayers(groups) {
  const box = $('top-payers');
  if (!groups.length) {
    box.replaceChildren(el('p', { class: 'state', text: 'No settled payments yet.' }));
    return;
  }
  const tones = ['blue', 'purple', 'cyan', 'emerald', 'amber'];
  box.replaceChildren(el('div', { class: 'payers' }, groups.map((g) => [
    el('h3', { text: `${g.asset.symbol} · ranked by settled volume` }),
    el('ol', {}, g.payers.map((p, i) => el('li', {},
      el('span', { class: 'rank', text: String(i + 1) }),
      el('div', { class: 'row' },
        el('span', {}, p.label ? el('span', { text: `${p.label} (local config) ` }) : null, addr(p.address, 'payer address')),
        el('span', { class: 'amt', text: p.total.display }),
      ),
      // ranked bar: width relative to the top payer of this asset (server-computed fraction)
      svg('svg', { class: 'rankbar', viewBox: '0 0 100 6', preserveAspectRatio: 'none', 'aria-hidden': 'true', focusable: 'false' },
        svg('rect', { class: 'track', x: 0, y: 0, width: 100, height: 6, rx: 3 }),
        svg('rect', { class: `fill-${tones[i % tones.length]}`, x: 0, y: 0, width: Math.max(2, p.fraction * 100).toFixed(2), height: 6, rx: 3 })),
      el('span', { class: 'secondary', text: `${p.count} settled ${p.count === 1 ? 'payment' : 'payments'}` }),
    ))),
  ])));
}

const rangeParam = () => $('range').value;
async function loadOverview() {
  try {
    const o = await getJson(`/api/overview?${new URLSearchParams({ since: rangeParam(), unit: $('volume-unit').value })}`);
    overviewCache = o;
    renderKpis(o);
    renderActivity(o.activityByClass);
    renderVolume(o.volumeOverTime);
    renderFeed(o.recentActivity);
    renderTopPayers(o.topPayers);
  } catch (e) {
    for (const id of ['kpis', 'activity-chart', 'volume-chart', 'top-payers']) showError($(id), 'the overview', e);
    $('activity-feed').replaceChildren(el('li', { class: 'error', role: 'alert', text: `Could not load recent activity: ${e.message}` }));
  }
}

// ---------- payments ----------
let paymentsCache = [];
let receiptsCache = null;

// Compact row for the Overview card: payer and payee share a cell, origin sits under the transaction link.
function compactPaymentRow(p) {
  const open = () => openEvidence(p.txHash);
  return el('tr', { class: 'clickable', onclick: (ev) => { if (!ev.target.closest('a,button')) open(); } },
    el('td', {}, el('button', { type: 'button', class: 'btn btn-small', 'aria-label': `Evidence for ${p.label}, transaction ${short(p.txHash, 6)}`, onclick: open }, 'Evidence')),
    el('td', {}, el('span', { class: 'mono nowrap', text: stamp(p.closedAt).slice(0, 10) }), el('span', { class: 'mono nowrap secondary', text: stamp(p.closedAt).slice(11) }), ago(p.closedAt) ? el('span', { class: 'secondary', text: ago(p.closedAt) }) : null),
    el('td', {}, classBadge(p)),
    el('td', {}, tierBadge(p.effectiveTier)),
    el('td', {}, p.reconciliation ? statusBadge(p.reconciliation.status, p.reconciliation.help) : el('span', { class: 'secondary', text: 'not reconciled' })),
    el('td', { class: 'num' }, p.amount?.display ?? '—'),
    el('td', {}, el('span', { class: 'stack' }, el('span', {}, el('span', { class: 'visually-hidden', text: 'payer ' }), addr(p.payer, 'payer address')), el('span', { class: 'secondary', 'aria-hidden': 'true', text: '↓' }), el('span', {}, el('span', { class: 'visually-hidden', text: 'payee ' }), addr(p.payee, 'payee address')))),
    el('td', {}, extLink(p.explorer, short(p.txHash, 6)), el('span', { class: 'secondary' }, originBadge(p.origin))),
  );
}

function paymentRow(p) {
  const open = () => openEvidence(p.txHash);
  return el('tr', { class: 'clickable', onclick: (ev) => { if (!ev.target.closest('a,button')) open(); } },
    el('td', {}, el('button', { type: 'button', class: 'btn btn-small', 'aria-label': `Evidence for ${p.label}, transaction ${short(p.txHash, 6)}`, onclick: open }, 'Evidence')),
    el('td', {}, el('span', { class: 'mono nowrap', text: stamp(p.closedAt) }), ago(p.closedAt) ? el('span', { class: 'secondary', text: ago(p.closedAt) }) : null),
    el('td', {}, classBadge(p), p.class !== p.effectiveClass ? el('span', { class: 'secondary', text: `classifier: ${p.class}` }) : null),
    el('td', {}, tierBadge(p.effectiveTier), p.tier !== p.effectiveTier ? el('span', { class: 'secondary', text: `classifier: ${p.tier}` }) : null),
    el('td', {}, p.reconciliation ? statusBadge(p.reconciliation.status, p.reconciliation.help) : el('span', { class: 'secondary', text: 'not reconciled' })),
    el('td', { class: 'num' }, p.amount?.display ?? '—', p.asset ? el('span', { class: 'secondary' }, assetTag(p.asset), ' SAC') : null),
    el('td', {}, addr(p.payer, 'payer address')),
    el('td', {}, addr(p.payee, 'payee address')),
    el('td', {}, originBadge(p.origin)),
    el('td', {}, extLink(p.explorer, short(p.txHash, 6))),
  );
}

async function loadRecent() {
  const tbody = $('recent-body');
  try {
    const { payments } = await getJson(`/api/payments?since=${rangeParam()}`);
    const latest = [...payments].sort((a, b) => b.ledger - a.ledger).slice(0, 6);
    if (!latest.length) {
      tbody.replaceChildren(el('tr', {}, el('td', { colspan: 8, class: 'state', text: 'No payments indexed yet.' })));
      return;
    }
    for (const p of latest) if (!paymentsCache.some((x) => x.txHash === p.txHash)) paymentsCache.push(p);
    tbody.replaceChildren(...latest.map(compactPaymentRow));
  } catch (e) {
    showError(tbody, 'recent payments', e, 8);
  }
}

async function loadPayments() {
  const tbody = $('payments-body');
  const form = new FormData($('filters'));
  const q = new URLSearchParams({ asset: form.get('asset'), origin: form.get('origin'), tier: form.get('tier'), since: rangeParam() });
  tbody.replaceChildren(el('tr', {}, el('td', { colspan: 10, class: 'state', text: 'Loading…' })));
  try {
    const data = await getJson(`/api/payments?${q}`);
    paymentsCache = data.payments;
    $('payments-count').textContent = `Showing ${data.count} of ${data.total} payments, oldest first.`;
    if (!data.payments.length) {
      tbody.replaceChildren(el('tr', {}, el('td', { colspan: 10, class: 'state', text: data.total ? 'No payments match these filters.' : 'No payments indexed yet. Run `npm run seed:fixtures` or start ingestion.' })));
      return;
    }
    tbody.replaceChildren(...data.payments.map(paymentRow));
  } catch (e) {
    $('payments-count').textContent = '';
    showError(tbody, 'payments', e, 10);
  }
}

// ---------- evidence dialog ----------
async function openEvidence(hash) {
  const dialog = $('evidence');
  const body = $('evidence-body');
  let p = paymentsCache.find((x) => x.txHash === hash);
  body.replaceChildren(el('p', { class: 'state', text: 'Loading evidence…' }));
  if (!dialog.open) dialog.showModal();
  try {
    if (!p) p = (await getJson('/api/payments')).payments.find((x) => x.txHash === hash);
    if (!p) {
      $('evidence-title').textContent = 'Transaction not indexed';
      body.replaceChildren(el('p', { class: 'error', role: 'alert', text: `No indexed payment has transaction hash ${hash}.` }));
      return;
    }
    if (!receiptsCache) receiptsCache = (await getJson('/api/receipts')).receipts;
    const related = receiptsCache.filter((r) => r.reference === hash);
    $('evidence-title').textContent = `${p.label} · ${short(hash, 6)}`;
    body.replaceChildren(
      el('dl', { class: 'kv' },
        el('dt', { text: 'Transaction hash' }), el('dd', {}, el('span', { class: 'mono', text: hash }), ' ', copyButton(hash, 'transaction hash'), ' ', extLink(p.explorer, 'stellar.expert')),
        el('dt', { text: 'Effective class' }), el('dd', { text: `${p.label} (${p.effectiveClass})` }),
        el('dt', { text: 'Effective tier' }), el('dd', {}, tierBadge(p.effectiveTier), ' ', p.tierHelp),
        el('dt', { text: 'Classifier' }), el('dd', { text: `${p.class} / ${p.tier}` }),
        el('dt', { text: 'Rule version' }), el('dd', { class: 'mono', text: p.ruleVersion }),
        el('dt', { text: 'Reconciliation' }), el('dd', {}, p.reconciliation ? statusBadge(p.reconciliation.status, p.reconciliation.help) : 'not reconciled'),
        el('dt', { text: 'Amount' }), el('dd', {}, p.amount ? `${p.amount.display} (${p.amount.baseUnits} base units)` : '—'),
        el('dt', { text: 'Asset' }), el('dd', {}, p.asset ? el('span', { class: 'mono', text: `${p.asset.symbol} SAC ${p.asset.key.assetId}` }) : '—'),
        el('dt', { text: 'Payer → payee' }), el('dd', {}, addr(p.payer, 'payer address'), ' → ', addr(p.payee, 'payee address')),
        el('dt', { text: 'Ledger / close time' }), el('dd', { text: `${p.ledger} · ${stamp(p.closedAt)}` }),
        el('dt', { text: 'Origin' }), el('dd', {}, originBadge(p.origin)),
      ),
      el('h3', { text: 'Why the classifier chose this' }),
      el('ol', {}, p.evidence.map((reason) => el('li', { text: reason }))),
      el('h3', { text: 'Receipts referencing this transaction hash' }),
      related.length ? el('ul', {}, related.map((r) => el('li', {},
        el('span', { class: 'mono', text: r.receiptId }), ' ',
        r.reconciliation ? statusBadge(r.reconciliation.status) : null,
        r.receiptId === p.confirmedByReceipt ? el('strong', { text: ' confirms this payment' }) : null,
        el('span', { class: 'secondary', text: `${r.protocol} · ${r.amount?.display ?? ''} · ${r.resource ?? ''} · reported ${stamp(r.reportedAt)} · origin ${r.origin}` }),
        r.reconciliation ? el('ul', {}, (r.reconciliation.evidence?.reasons ?? []).map((x) => el('li', { text: x }))) : null,
      ))) : el('p', { class: 'state', text: p.effectiveClass === 'transfer' ? 'No receipt. Without one, this SAC transfer cannot be confirmed as an MPP charge.' : 'No receipt references this transaction hash.' }),
    );
  } catch (e) {
    showError(body, 'evidence', e);
  }
}

// ---------- channels ----------
async function loadChannels() {
  const tbody = $('channels-body');
  try {
    const { channels } = await getJson('/api/channels');
    $('channels-note').textContent = `One-way payment channels deployed from known contract code. Paid requests inside a session are off-chain commitments; only the open and the close are on-chain. ${meta?.closingNote ?? ''}. ${meta?.staleThresholdNote ?? ''}`;
    if (!channels.length) {
      tbody.replaceChildren(el('tr', {}, el('td', { colspan: 9, class: 'state', text: 'No payment channels indexed yet.' })));
      return;
    }
    tbody.replaceChildren(...channels.map((c) => el('tr', {},
      el('td', {}, el('span', { class: 'addr' }, extLink(c.link, short(c.contractId, 6)), copyButton(c.contractId, 'channel contract ID')), el('span', { class: 'secondary' }, originBadge(c.origin))),
      el('td', {}, el('span', { class: 'badge st-neutral', text: c.status }), c.statusInferred ? [' ', el('span', { class: 'badge inferred', tabindex: 0, 'data-help': c.statusNote, text: 'inferred' })] : null),
      el('td', { class: 'num', text: c.deposit?.display ?? '—' }),
      el('td', { class: 'num', text: c.withdrawn?.display ?? '—' }),
      el('td', { class: 'num', text: c.refunded?.display ?? '—' }),
      el('td', { class: 'num', text: c.reconciliation?.reportedTotal?.display ?? '—' }),
      el('td', { class: 'num', text: c.reconciliation?.settled?.display ?? '—' }),
      el('td', {}, c.reconciliation ? statusBadge(c.reconciliation.status, c.reconciliation.statusHelp) : '—',
        c.reconciliation?.locked ? el('span', { class: 'secondary', text: `locked ${c.reconciliation.locked.display}` }) : null),
      el('td', {}, c.openTx ? extLink(`https://stellar.expert/explorer/testnet/tx/${c.openTx}`, 'open') : '—', ' / ', c.closeTx ? extLink(`https://stellar.expert/explorer/testnet/tx/${c.closeTx}`, 'close') : 'not closed'),
    )));
  } catch (e) {
    showError(tbody, 'channels', e, 9);
  }
}

// ---------- reconciliation ----------
const SUBJECT_TITLE = { receipt: 'Receipts (merchant claims)', tx: 'Ledger-only SAC transfers', channel: 'Channels (session settlement)' };
async function loadSummary() {
  const body = $('summary-body');
  try {
    const s = await getJson('/api/reconciliation/summary');
    const byAsset = new Map();
    for (const a of s.payments.assets) byAsset.set(a.asset.key.assetId, { asset: a.asset, payments: a, recon: null });
    for (const a of s.assets) {
      const k = a.asset.key.assetId;
      if (!byAsset.has(k)) byAsset.set(k, { asset: a.asset, payments: null, recon: null });
      byAsset.get(k).recon = a.bySubject;
    }
    if (byAsset.size === 0) {
      body.replaceChildren(el('p', { class: 'state', text: 'No payments or receipts yet. Run `npm run seed:fixtures`, ingest from the RPC, or post a receipt.' }));
      return;
    }
    const cards = [];
    for (const { asset, payments, recon } of byAsset.values()) {
      // Each tier is split into settled and not-settled rows; structural = channel closes (settled) and channel opens
      // (deposited, locked). The settled rows add up to the Settled volume KPI.
      const tierRows = (payments?.rows ?? []).flatMap((r) => [
        el('dt', {}, tierBadge(r.tier), ` ${r.count} tx`, el('span', { class: 'secondary', text: r.label })),
        el('dd', { text: r.total.display }),
      ]);
      const totals = payments?.settled ? el('dl', { class: 'sum-totals' },
        el('dt', { text: `Settled, ${payments.settled.count} tx (= Settled volume KPI)` }), el('dd', { text: payments.settled.total.display }),
        el('dt', { text: `Not settled, ${payments.notSettled.count} tx` }), el('dd', { text: payments.notSettled.total.display }),
      ) : null;
      const reconBlocks = recon ? Object.entries(recon).flatMap(([subject, statuses]) => [
        el('h4', { text: SUBJECT_TITLE[subject] ?? subject }),
        el('dl', {}, Object.entries(statuses).flatMap(([status, v]) => [
          el('dt', {}, statusBadge(status), ` ${v.count}`),
          el('dd', { text: subject === 'tx' || status === 'matched' ? v.observed.display : (v.expected?.baseUnits !== '0' ? v.expected.display : v.observed.display) }),
        ])),
      ]) : [el('p', { class: 'state', text: 'No reconciliation results for this asset.' })];
      cards.push(el('article', { class: 'sum-card', 'aria-label': `${asset.symbol} summary` },
        el('h3', { title: asset.key.assetId, text: asset.symbol }),
        el('p', { class: 'secondary', text: `${asset.displayName} · SAC ${short(asset.key.assetId, 6)}` }),
        el('h4', { text: 'Payments by effective tier' }),
        tierRows.length ? el('dl', { class: 'tier-rows' }, tierRows) : el('p', { class: 'state', text: 'No payments in this asset.' }),
        totals,
        tierRows.length ? el('p', { class: 'note small', text: s.payments.note }) : null,
        reconBlocks,
      ));
    }
    body.replaceChildren(...cards, el('p', { class: 'note', text: s.note }));
  } catch (e) {
    showError(body, 'the summary', e);
  }
}

async function loadExceptions() {
  const body = $('exceptions-body');
  try {
    const { results } = await getJson('/api/reconciliation?attention=1');
    if (!results.length) {
      body.replaceChildren(el('p', { class: 'state', text: 'No exceptions: no mismatched or duplicate receipts, no missing transactions, and no channels holding a locked balance.' }));
      return;
    }
    const order = { amount_mismatch: 0, payer_mismatch: 0, recipient_mismatch: 0, asset_mismatch: 0, duplicate_reference: 1, not_found: 2, failed_on_chain: 2, session_total_mismatch: 3, stale_channel: 4, refundable_channel: 5 };
    results.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9));
    body.replaceChildren(...results.map((r) => {
      const warn = r.status === 'refundable_channel' || r.status === 'stale_channel';
      const amounts = [];
      if (r.expected) amounts.push(`reported ${r.expected.display}`);
      if (r.observed) amounts.push(`${warn ? 'locked' : 'on ledger'} ${r.observed.display}`);
      return el('article', { class: `exception${warn ? ' warn' : ''}` },
        el('h3', {}, statusBadge(r.status, r.statusHelp), el('span', { class: 'mono', text: `${r.subjectType} ${short(r.subjectId, 10)}` }), r.origin ? originBadge(r.origin) : null),
        el('p', { text: r.statusHelp ?? '' }),
        amounts.length ? el('p', { text: amounts.join(' · ') }) : null,
        el('ul', {}, (r.evidence?.reasons ?? []).map((reason) => el('li', { text: reason }))),
        r.status === 'stale_channel' ? el('p', { class: 'note', text: meta?.staleThresholdNote ?? '' }) : null,
        el('p', {}, r.link ? extLink(r.link, r.subjectType === 'channel' ? 'View channel contract on stellar.expert' : 'View transaction on stellar.expert') : el('span', { class: 'secondary', text: 'No on-chain link: the referenced transaction hash has not been indexed.' })),
      );
    }));
  } catch (e) {
    showError(body, 'exceptions', e);
  }
}

// ---------- methodology ----------
function renderMethodology() {
  if (!meta) return;
  $('method-tiers').replaceChildren(...['unclassified', 'probable', 'structural', 'confirmed'].flatMap((t) => [el('dt', {}, tierBadge(t)), el('dd', { text: meta.tierHelp[t] })]));
  $('method-versions').textContent = `classifier ${meta.ruleVersion}, reconciler ${meta.reconVersion}, decoder ${meta.decoderVersion}`;
  $('method-origins').replaceChildren(...['recorded', 'synthetic', 'live'].flatMap((o) => [el('dt', {}, originBadge(o)), el('dd', { text: meta.originHelp[o] })]));
  $('method-thresholds').textContent = `"refundable" comes from the contract's refund waiting period (ledgers since the channel opened). ${meta.staleThresholdNote}`;
  $('method-scan-limit').textContent = String(meta.facilitatorScanMaxLedgers);
}

// ---------- start ----------
async function refreshAll() {
  await loadHealth();
  await Promise.all([loadNetwork(), loadOverview(), loadRecent(), loadPayments(), loadChannels(), loadExceptions(), loadSummary()]);
}

async function init() {
  applyTheme(readTheme());
  $('theme-toggle').addEventListener('click', toggleTheme);
  window.addEventListener('hashchange', route);
  route();
  $('filters').addEventListener('change', loadPayments);
  $('filters').addEventListener('submit', (e) => e.preventDefault());
  $('evidence-close').addEventListener('click', () => $('evidence').close());
  try {
    meta = await getJson('/api/meta');
  } catch (e) {
    $('method-tiers').replaceChildren(el('p', { class: 'error', role: 'alert', text: `Could not load definitions: ${e.message}` }));
  }
  renderMethodology();
  if (meta?.version) $('app-version').textContent = `OrbitScope v${meta.version}`;
  await loadHealth();
  // Refresh selector exists only in live mode; recorded data never changes.
  $('refresh-control').hidden = health?.mode !== 'live';
  $('range').addEventListener('change', () => Promise.all([loadOverview(), loadRecent(), loadPayments()]));
  $('volume-unit').addEventListener('change', loadOverview);
  $('volume-asset').addEventListener('change', () => { if (overviewCache) renderVolume(overviewCache.volumeOverTime); });
  let timer = null;
  $('refresh').addEventListener('change', () => {
    clearInterval(timer);
    timer = null;
    const s = Number($('refresh').value);
    if (health?.mode === 'live' && s > 0) timer = setInterval(refreshAll, s * 1000);
  });
  await refreshAll();
  const m = location.hash.match(/^#tx=([0-9a-f]{64})$/);
  if (m) await openEvidence(m[1]);
  document.body.dataset.ready = '1'; // used by scripts/screenshots.js
}

init();
