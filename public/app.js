// OrbitScope dashboard. Plain ES module, no framework, no build step.
// Every value from the API is inserted with textContent (never innerHTML), because receipts are untrusted input.
// All amounts arrive pre-formatted by the server (formatAmount + asset registry); this file does no money math.

const $ = (id) => document.getElementById(id);

function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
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

const short = (s, n = 4) => (typeof s === 'string' && s.length > 2 * n + 3 ? `${s.slice(0, n)}…${s.slice(-n)}` : s ?? '—');
const addr = (a) => (a ? el('span', { class: 'mono nowrap', title: a }, short(a)) : '—');
const utc = (iso) => (iso ? `${iso.slice(0, 10)} ${iso.slice(11, 19)}` : '—');
const extLink = (href, text) => (href ? el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text, el('span', { class: 'visually-hidden', text: ' (opens stellar.expert)' })) : '—');

const TIER_CLASS = { confirmed: 'tier-confirmed', probable: 'tier-probable', structural: 'tier-structural', unclassified: 'tier-unclassified' };
const STATUS_CLASS = {
  matched: 'st-ok', session_settled: 'st-ok', session_open: 'st-info', unreported: 'st-warn', refundable_channel: 'st-warn',
  stale_channel: 'st-warn', duplicate_reference: 'st-bad', amount_mismatch: 'st-bad', payer_mismatch: 'st-bad',
  recipient_mismatch: 'st-bad', asset_mismatch: 'st-bad', not_found: 'st-bad', failed_on_chain: 'st-bad', session_total_mismatch: 'st-bad',
};
const statusLabel = (s) => s.replace(/_/g, ' ');

let meta = null;
const tierBadge = (tier) => el('span', { class: `badge ${TIER_CLASS[tier] ?? 'tier-unclassified'}`, tabindex: 0, 'data-help': meta?.tierHelp?.[tier] ?? tier, 'aria-label': `tier: ${meta?.tierHelp?.[tier] ?? tier}` }, tier);
const statusBadge = (status, help) => el('span', { class: `badge ${STATUS_CLASS[status] ?? 'st-neutral'}`, tabindex: 0, 'data-help': help ?? meta?.statusHelp?.[status] ?? status, 'aria-label': `${statusLabel(status)}: ${help ?? meta?.statusHelp?.[status] ?? ''}` }, statusLabel(status));
const assetCell = (asset) => (asset ? el('span', { title: `${asset.displayName} — contract ${asset.key.assetId}`, class: 'badge st-neutral' }, asset.symbol) : '—');

// ---------- banner ----------
async function loadBanner() {
  try {
    const h = await getJson('/api/health');
    $('notice').textContent = h.notice;
    const t = h.origins.transactions;
    const r = h.origins.receipts;
    $('origins').textContent = `Transactions: ${t.recorded} recorded, ${t.synthetic} synthetic, ${t.live} live · Receipts: ${r.recorded} recorded, ${r.synthetic} synthetic, ${r.live} live`;
  } catch (e) {
    $('origins').textContent = `Could not load data origins: ${e.message}`;
  }
}

// ---------- summary ----------
const SUBJECT_TITLE = { receipt: 'Receipts (merchant claims)', tx: 'Ledger-only transfers', channel: 'Channels (session settlement)' };
async function loadSummary() {
  const body = $('summary-body');
  try {
    const s = await getJson('/api/reconciliation/summary');
    const byAsset = new Map();
    for (const a of s.payments.assets) byAsset.set(a.asset.key.assetId, { asset: a.asset, payments: a.byTier, recon: null });
    for (const a of s.assets) {
      const k = a.asset.key.assetId;
      if (!byAsset.has(k)) byAsset.set(k, { asset: a.asset, payments: {}, recon: null });
      byAsset.get(k).recon = a.bySubject;
    }
    if (byAsset.size === 0) {
      body.replaceChildren(el('p', { class: 'state', text: 'No payments or receipts yet. Run `npm run seed:fixtures`, ingest live data, or post a receipt.' }));
      return;
    }
    const cards = [];
    for (const { asset, payments, recon } of byAsset.values()) {
      const tierRows = ['confirmed', 'probable', 'structural', 'unclassified'].filter((t) => payments[t]).flatMap((t) => [
        el('dt', {}, tierBadge(t), ` ${payments[t].count} tx`),
        el('dd', { text: payments[t].total.display }),
      ]);
      const reconBlocks = recon ? Object.entries(recon).map(([subject, statuses]) => [
        el('h4', { text: SUBJECT_TITLE[subject] ?? subject }),
        el('dl', {}, Object.entries(statuses).flatMap(([status, v]) => [
          el('dt', {}, statusBadge(status), ` ${v.count}`),
          el('dd', { text: subject === 'tx' || status === 'matched' ? v.observed.display : (v.expected?.baseUnits !== '0' ? v.expected.display : v.observed.display) }),
        ])),
      ]) : [el('p', { class: 'state', text: 'No reconciliation results for this asset.' })];
      cards.push(el('article', { class: 'card', 'aria-label': `${asset.symbol} summary` },
        el('h3', { title: asset.key.assetId }, `${asset.symbol} `, el('span', { class: 'secondary', text: `${asset.displayName} · ${short(asset.key.assetId, 6)}` })),
        el('h4', { text: 'Payments by effective tier' }),
        tierRows.length ? el('dl', {}, tierRows) : el('p', { class: 'state', text: 'No payments in this asset.' }),
        reconBlocks.flat(),
      ));
    }
    body.replaceChildren(...cards, el('p', { class: 'note wide', text: s.note }));
  } catch (e) {
    showError(body, 'the summary', e);
  }
}

// ---------- exceptions ----------
async function loadExceptions() {
  const body = $('exceptions-body');
  try {
    const { results } = await getJson('/api/reconciliation?attention=1');
    if (!results.length) {
      body.replaceChildren(el('p', { class: 'state', text: 'Nothing needs attention: no mismatched or duplicate receipts and no channels holding funds.' }));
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
        el('h3', {}, statusBadge(r.status, r.statusHelp), el('span', { class: 'mono', text: `${r.subjectType} ${short(r.subjectId, 10)}` }), r.origin ? el('span', { class: 'secondary', text: `origin: ${r.origin}` }) : null),
        el('p', { text: r.statusHelp ?? '' }),
        amounts.length ? el('p', { text: amounts.join(' · ') }) : null,
        el('ul', {}, (r.evidence?.reasons ?? []).map((reason) => el('li', { text: reason }))),
        r.status === 'stale_channel' ? el('p', { class: 'note', text: meta?.staleThresholdNote ?? '' }) : null,
        el('p', {}, r.link ? extLink(r.link, r.subjectType === 'channel' ? 'View channel contract on stellar.expert' : 'View transaction on stellar.expert') : el('span', { class: 'secondary', text: 'No on-chain link: the referenced transaction was not found.' })),
      );
    }));
  } catch (e) {
    showError(body, 'exceptions', e);
  }
}

// ---------- payments ----------
let paymentsCache = [];
let receiptsCache = null;

async function loadPayments() {
  const tbody = $('payments-body');
  const form = new FormData($('filters'));
  const q = new URLSearchParams({ asset: form.get('asset'), origin: form.get('origin'), tier: form.get('tier') });
  tbody.replaceChildren(el('tr', {}, el('td', { colspan: 10, class: 'state', text: 'Loading payments…' })));
  try {
    const data = await getJson(`/api/payments?${q}`);
    paymentsCache = data.payments;
    $('payments-count').textContent = `Showing ${data.count} of ${data.total} payments.`;
    if (!data.payments.length) {
      tbody.replaceChildren(el('tr', {}, el('td', { colspan: 10, class: 'state', text: data.total ? 'No payments match these filters.' : 'No payments yet. Run `npm run seed:fixtures` or start ingestion.' })));
      return;
    }
    tbody.replaceChildren(...data.payments.map((p) => {
      const open = () => openEvidence(p.txHash);
      return el('tr', { class: 'clickable', onclick: (ev) => { if (!ev.target.closest('a,button')) open(); } },
        el('td', {}, el('button', { type: 'button', class: 'details-btn', 'aria-label': `Evidence for ${p.label} ${short(p.txHash, 6)}`, onclick: open }, 'Evidence')),
        el('td', { class: 'mono nowrap', text: utc(p.closedAt) }),
        el('td', {}, p.label, p.class !== p.effectiveClass ? el('span', { class: 'secondary', text: `classifier: ${p.class}` }) : null),
        el('td', {}, tierBadge(p.effectiveTier), p.tier !== p.effectiveTier ? el('span', { class: 'secondary', text: `classifier: ${p.tier}` }) : null),
        el('td', {}, assetCell(p.asset)),
        el('td', { class: 'num', text: p.amount?.display ?? '—' }),
        el('td', {}, addr(p.payer)),
        el('td', {}, addr(p.payee)),
        el('td', { text: p.origin }),
        el('td', {}, extLink(p.explorer, short(p.txHash, 6))),
      );
    }));
  } catch (e) {
    $('payments-count').textContent = '';
    showError(tbody, 'payments', e, 10);
  }
}

// ---------- evidence panel ----------
async function openEvidence(hash) {
  const dialog = $('evidence');
  const body = $('evidence-body');
  let p = paymentsCache.find((x) => x.txHash === hash);
  body.replaceChildren(el('p', { class: 'state', text: 'Loading evidence…' }));
  if (!dialog.open) dialog.showModal();
  if (history.replaceState) history.replaceState(null, '', `#tx=${hash}`);
  try {
    if (!p) p = (await getJson('/api/payments')).payments.find((x) => x.txHash === hash);
    if (!p) {
      $('evidence-title').textContent = 'Transaction not found';
      body.replaceChildren(el('p', { class: 'error', role: 'alert', text: `No stored payment with hash ${hash}.` }));
      return;
    }
    if (!receiptsCache) receiptsCache = (await getJson('/api/receipts')).receipts;
    const related = receiptsCache.filter((r) => r.reference === hash);
    $('evidence-title').textContent = `${p.label} · ${short(hash, 6)}`;
    body.replaceChildren(
      el('dl', { class: 'kv' },
        el('dt', { text: 'Transaction' }), el('dd', {}, el('span', { class: 'mono', text: hash }), ' ', extLink(p.explorer, 'stellar.expert')),
        el('dt', { text: 'Effective class' }), el('dd', { text: `${p.label} (${p.effectiveClass})` }),
        el('dt', { text: 'Effective tier' }), el('dd', {}, tierBadge(p.effectiveTier), ' ', p.tierHelp),
        el('dt', { text: 'Classifier' }), el('dd', { text: `${p.class} / ${p.tier}` }),
        el('dt', { text: 'Rule version' }), el('dd', { class: 'mono', text: p.ruleVersion }),
        el('dt', { text: 'Amount' }), el('dd', { text: p.amount?.display ?? '—' }),
        el('dt', { text: 'Payer → payee' }), el('dd', {}, addr(p.payer), ' → ', addr(p.payee)),
        el('dt', { text: 'Ledger / time' }), el('dd', { text: `${p.ledger} · ${utc(p.closedAt)} UTC` }),
        el('dt', { text: 'Origin' }), el('dd', { text: p.origin }),
      ),
      el('h3', { text: 'Why the classifier chose this' }),
      el('ol', {}, p.evidence.map((reason) => el('li', { text: reason }))),
      el('h3', { text: 'Receipts referencing this transaction' }),
      related.length ? el('ul', {}, related.map((r) => el('li', {},
        el('span', { class: 'mono', text: r.receiptId }), ' ',
        r.reconciliation ? statusBadge(r.reconciliation.status) : null,
        r.receiptId === p.confirmedByReceipt ? el('strong', { text: ' — confirms this payment' }) : null,
        el('span', { class: 'secondary', text: `${r.protocol} · ${r.amount?.display ?? ''} · ${r.resource ?? ''} · reported ${utc(r.reportedAt)} UTC · origin ${r.origin}` }),
        r.reconciliation ? el('ul', {}, (r.reconciliation.evidence?.reasons ?? []).map((x) => el('li', { text: x }))) : null,
      ))) : el('p', { class: 'state', text: p.effectiveClass === 'transfer' ? 'No receipt. Without one, this transfer cannot be confirmed as an MPP charge.' : 'No receipt references this transaction.' }),
    );
  } catch (e) {
    showError(body, 'evidence', e);
  }
}

function closeEvidence() {
  $('evidence').close();
}

// ---------- channels ----------
async function loadChannels() {
  const tbody = $('channels-body');
  try {
    const { channels } = await getJson('/api/channels');
    $('channels-note').textContent = `${meta?.closingNote ?? ''}. ${meta?.staleThresholdNote ?? ''}`;
    if (!channels.length) {
      tbody.replaceChildren(el('tr', {}, el('td', { colspan: 9, class: 'state', text: 'No payment channels seen yet.' })));
      return;
    }
    tbody.replaceChildren(...channels.map((c) => el('tr', {},
      el('td', {}, extLink(c.link, short(c.contractId, 6))),
      el('td', {}, el('span', { class: 'badge st-neutral', text: c.status }), c.statusInferred ? el('span', { class: 'badge inferred', tabindex: 0, 'data-help': c.statusNote, text: 'inferred' }) : null),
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

// ---------- start ----------
async function init() {
  try {
    meta = await getJson('/api/meta');
    $('tier-legend').replaceChildren(...['confirmed', 'probable', 'structural', 'unclassified'].flatMap((t) => [el('dt', {}, tierBadge(t)), el('dd', { text: meta.tierHelp[t] })]));
  } catch (e) {
    $('tier-legend').replaceChildren(el('p', { class: 'error', role: 'alert', text: `Could not load tier descriptions: ${e.message}` }));
  }
  $('filters').addEventListener('change', loadPayments);
  $('filters').addEventListener('submit', (e) => e.preventDefault());
  $('evidence-close').addEventListener('click', closeEvidence);
  $('evidence').addEventListener('close', () => {
    if (location.hash.startsWith('#tx=') && history.replaceState) history.replaceState(null, '', location.pathname + location.search);
  });
  await Promise.all([loadBanner(), loadSummary(), loadExceptions(), loadPayments(), loadChannels()]);
  const m = location.hash.match(/^#tx=([0-9a-f]{64})$/);
  if (m) await openEvidence(m[1]);
  document.body.dataset.ready = '1'; // used by scripts/screenshots.js
}

init();
