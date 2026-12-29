// Plain-words explanation of one stored transaction (npm run explain). Reads the database only and decides nothing:
// every class, tier and reconciliation status shown here was produced and stored by src/classify.js and
// src/reconcile.js; this module only looks them up and words them. Testnet only.
import { paymentView, reconciliationByTx, receiptView, STATUS_HELP, CLASS_LABELS, NETWORK_NAME } from './views.js';
import { CONFIRMABLE_CLASSES } from './overview.js';

export const HASH = /^[0-9a-f]{64}$/;

export const CONFIRM_LINE = 'To confirm this payment you need a receipt matching: transaction hash, asset contract, recipient, exact amount in base units';

export const ingestCommand = (hash) => `npm run ingest -- --hash ${hash}`;

/** What the ledger alone can and cannot say about this transaction. Wording only; the class comes from the classifier. */
function ledgerAlone(v) {
  const rid = v.confirmedByReceipt;
  switch (v.class) {
    case 'transfer':
      return rid
        ? `The ledger alone cannot tell what this was: on-chain it is an ordinary token transfer, identical to a plain transfer. It is shown as "${v.label}" only because merchant receipt ${rid} matched it.`
        : 'The ledger alone cannot tell what this was. A plain token transfer and an MPP charge look identical on-chain, so it stays "SAC transfer (no protocol marker)" until a merchant receipt matches it.';
    case 'x402':
      return rid
        ? `The ledger alone cannot prove x402: on-chain it only has the shape of a settlement by a known facilitator (probable). It is shown as "${v.label}" because merchant receipt ${rid} matched it.`
        : 'The ledger alone cannot prove this was x402. It has the shape of a settlement by a known facilitator, which makes it probable, but facilitator accounts are not exclusive to x402 and nothing on-chain names the protocol.';
    case 'mpp_channel_open':
      return 'On-chain this deploys a one-way payment channel from known contract code. That proves a channel exists, not that MPP is used on top of it. The deposit stays locked in the channel; it has not been paid to anyone yet.';
    case 'mpp_channel_close':
      return 'On-chain this settles a one-way payment channel: the total withdrawn to the recipient at close. The individual paid requests happened off-chain and are not visible here; only merchant session receipts can describe them.';
    case 'failed':
      return 'This transaction failed on-chain and moved no funds.';
    case 'contract_deploy':
      return 'A contract was deployed from wasm that is not in the known channel list. The ledger alone says nothing about payments here.';
    default:
      return 'No classification rule matched. The ledger alone says nothing about payments here.';
  }
}

/**
 * @param {ReturnType<import('./db.js').openDb>} store
 * @param {string} hash 64-character lowercase hex transaction hash
 * @returns {object|null} null when the hash is not in the database
 */
export function explainTransaction(store, hash) {
  const row = store.getPayment(hash);
  if (!row) {
    const raw = store.getRawTx(hash);
    if (!raw) return null;
    return {
      found: true, classified: false, transactionHash: hash, network: 'testnet', networkName: NETWORK_NAME,
      ledger: raw.ledger, closedAt: raw.closed_at, origin: raw.origin, rpcStatus: raw.status,
      note: 'The raw transaction is stored but has not been classified yet. Run: npm run derive',
    };
  }

  const byId = new Map(store.listReceipts().map((r) => [r.receipt_id, r]));
  const recon = store.listReconciliation();
  const channels = store.listChannels();
  const v = paymentView(row, byId, reconciliationByTx(recon, byId, channels));

  const reconciliation = [];
  for (const r of recon) {
    const base = { status: r.status, statusHelp: STATUS_HELP[r.status] ?? null, reasons: r.evidence?.reasons ?? [] };
    if (r.subject_type === 'receipt') {
      const rc = byId.get(r.subject_id);
      if (!rc || rc.protocol === 'mpp-session' || rc.reference !== hash) continue;
      const rv = receiptView(rc);
      reconciliation.push({ kind: 'receipt', receiptId: rc.receipt_id, protocol: rc.protocol, merchant: rc.merchant, claimedAmount: rv.amount, reportedAt: rc.reported_at, origin: rc.origin, ...base });
    } else if (r.subject_type === 'tx' && r.subject_id.slice(0, 64) === hash) {
      reconciliation.push({ kind: 'ledger-only', receiptId: null, ...base });
    } else if (r.subject_type === 'channel') {
      const c = channels.find((x) => x.contract_id === r.subject_id);
      if (c && (c.open_tx === hash || c.close_tx === hash)) reconciliation.push({ kind: 'channel', channel: c.contract_id, sessionReceipts: r.evidence?.receipts ?? [], ...base });
    }
  }
  const order = { receipt: 0, 'ledger-only': 1, channel: 2 };
  reconciliation.sort((a, b) => order[a.kind] - order[b.kind]);

  const confirmable = CONFIRMABLE_CLASSES.includes(v.effectiveClass);
  return {
    found: true,
    classified: true,
    transactionHash: hash,
    network: 'testnet',
    networkName: NETWORK_NAME,
    explorer: v.explorer,
    ledger: v.ledger,
    closedAt: v.closedAt,
    origin: v.origin,
    class: v.class,
    classLabel: CLASS_LABELS[v.class] ?? v.class,
    tier: v.tier,
    effectiveClass: v.effectiveClass,
    effectiveClassLabel: v.label,
    effectiveTier: v.effectiveTier,
    tierHelp: v.tierHelp,
    confirmedByReceipt: v.confirmedByReceipt,
    payment: v.amount && v.asset
      ? { asset: v.asset.symbol, assetContract: v.asset.key.assetId, amount: v.amount, payer: v.payer, payee: v.payee }
      : null,
    ruleVersion: v.ruleVersion,
    evidence: v.evidence,
    ledgerAlone: ledgerAlone(v),
    reconciliation,
    toConfirm: confirmable && !v.confirmedByReceipt ? CONFIRM_LINE : null,
    confirmNote: confirmable
      ? null
      : "A merchant receipt cannot confirm this kind of transaction. MPP session receipts are checked against the channel's withdrawn total instead (see the reconciliation lines).",
  };
}

export function notFoundResult(hash, searched) {
  return {
    found: false,
    transactionHash: hash,
    searched,
    ingestCommand: ingestCommand(hash),
    message: 'This transaction is not in the local database.',
  };
}

// Text output is ASCII only so it reads the same in every Windows console; JSON keeps the original characters.
const ascii = (s) => String(s).replace(/\u2026/g, '...').replace(/[\u2013\u2014]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"');
const utc = (iso) => (iso ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : 'unknown time');
const field = (name, value) => `${`${name}`.padEnd(18)}${ascii(value)}`;

export function formatNotFound(x) {
  return [
    `Transaction ${x.transactionHash} is not in the local database.`,
    `Searched: ${x.searched.join(', ')}`,
    '',
    'To fetch it from the Stellar testnet RPC (needs network access) and store it, run:',
    `  ${x.ingestCommand}`,
    'It is stored in data/orbitscope.db, or the file named by ORBITSCOPE_DB. Then run this command again.',
  ].join('\n');
}

export function formatExplanation(x) {
  if (!x.found) return formatNotFound(x);
  const out = [];
  out.push(field('Transaction', x.transactionHash));
  out.push(field('Network', x.networkName));
  if (x.database) out.push(field('Database', x.database));
  out.push(field('Ledger', `${x.ledger} (closed ${utc(x.closedAt)})`));
  out.push(field('Origin', x.origin));
  if (!x.classified) {
    out.push('', ascii(x.note));
    return out.join('\n');
  }
  out.push(field('Explorer', x.explorer));
  out.push('');
  out.push(field('Class', `${x.class} (${x.classLabel})`));
  out.push(field('Tier', x.tier));
  out.push(field('Effective class', `${x.effectiveClass} (${x.effectiveClassLabel})`));
  out.push(field('Effective tier', x.effectiveTier));
  out.push(field('Rule version', x.ruleVersion));
  if (x.payment) {
    out.push(field('Amount', `${x.payment.amount.display} (${x.payment.amount.baseUnits} base units of ${x.payment.asset} SAC ${x.payment.assetContract})`));
    if (x.payment.payer) out.push(field('Payer', x.payment.payer));
    if (x.payment.payee) out.push(field('Payee', x.payment.payee));
  }
  out.push('', 'What the ledger alone can tell:', `  ${ascii(x.ledgerAlone)}`);
  out.push('', `Evidence (classifier ${x.ruleVersion}):`);
  for (const line of x.evidence) out.push(`  - ${ascii(line)}`);
  out.push('', 'Reconciliation:');
  if (x.reconciliation.length === 0) out.push('  No receipt references this transaction.');
  for (const r of x.reconciliation) {
    if (r.kind === 'receipt') {
      out.push(`  - Receipt ${r.receiptId} (${r.protocol}, ${r.origin}, claims ${r.claimedAmount?.display ?? 'an unknown amount'}): ${r.status}`);
    } else if (r.kind === 'channel') {
      out.push(`  - Channel ${r.channel}: ${r.status}`);
    } else {
      out.push(`  - No receipt references it; ledger-only result: ${r.status}`);
    }
    if (r.statusHelp) out.push(`      ${ascii(r.statusHelp)}`);
    for (const reason of r.reasons) out.push(`      * ${ascii(reason)}`);
  }
  out.push('');
  if (x.toConfirm) out.push(x.toConfirm);
  else if (x.confirmedByReceipt) out.push(`Confirmed by receipt ${x.confirmedByReceipt}: it matches the transaction hash, asset contract, recipient and exact amount in base units.`);
  else if (x.confirmNote) out.push(ascii(x.confirmNote));
  return out.join('\n');
}
