// Transaction classifier. A pure function: same input + same context -> same output. No I/O, no clock.
//
// Input:  a decoded transaction (src/decode.js; same shape as docs/spike-raw/*.analysis.json)
// Output: { class, tier, evidence: string[], ruleVersion }
//
// Tiers (weakest to strongest): "unclassified" | "probable" | "structural" | "confirmed".
// The classifier NEVER returns "confirmed": only a matching merchant receipt (reconciler, Task 5) can confirm.
//
// Rules (RULE_VERSION below; bump it whenever a rule changes so stored results can be recomputed):
//  R0 failed      status != SUCCESS                                                           -> failed / unclassified
//  R1 channel open create_contract with a wasm hash in the known one-way-channel list          -> mpp_channel_open / structural
//     (create_contract with any other wasm                                                     -> contract_deploy / unclassified)
//  R2 channel close close / withdraw / refund events emitted by a known channel contract       -> mpp_channel_close / structural
//  R3 x402        fee bump; inner source AND fee source in the facilitator set; single SAC
//                 transfer on a registered asset authorised by the payer's address credential -> x402 / probable
//  R4 transfer    single SAC transfer on a registered asset, no other marker                   -> transfer / unclassified
//                 (rules .2: a sponsored submission - fee bump or a source other than the payer - is described in
//                 the evidence, e.g. a sponsored MPP charge; class and tier do not change)
//  R5 other       anything else                                                                -> other / unclassified
export const RULE_VERSION = 'rules-2026-12-24.2';
export const CLASSES = Object.freeze(['failed', 'mpp_channel_open', 'contract_deploy', 'mpp_channel_close', 'x402', 'transfer', 'other']);

const LIFECYCLE_TOPICS = new Set(['close', 'withdraw', 'refund']);
const ADDRESS_CREDENTIALS = new Set(['address', 'address_v2']);
const DIGITS = /^[0-9]+$/;

const result = (cls, tier, evidence) => ({ class: cls, tier, evidence, ruleVersion: RULE_VERSION });
const short = (s) => (typeof s === 'string' && s.length > 12 ? `${s.slice(0, 6)}…${s.slice(-6)}` : String(s));

/**
 * @typedef {object} ClassifyContext
 * @property {Set<string>} facilitatorAccounts  accounts from the facilitators' /supported endpoints
 * @property {Map<string,string>} [facilitatorByAccount] account -> facilitator URL (for evidence text)
 * @property {Set<string>} knownChannelWasmHashes
 * @property {Map<string,string>} knownChannels  channel contract ID -> how it became known
 * @property {{ has(key): boolean, lookup(key): any }} registry  asset registry
 * @property {string} network  our network name, e.g. "testnet"
 */

/**
 * @param {object} tx decoded transaction
 * @param {ClassifyContext} ctx
 */
export function classify(tx, ctx) {
  if (!tx || typeof tx !== 'object' || !Array.isArray(tx.operations) || !Array.isArray(tx.events)) {
    throw new TypeError('classify expects a decoded transaction with operations[] and events[]');
  }
  const events = tx.events;
  const ops = tx.operations;

  // R0
  if (tx.status !== 'SUCCESS') {
    return result('failed', 'unclassified', [`R0: transaction status is ${tx.status}; failed transactions move no funds and are not classified`]);
  }

  // R1
  const createIdx = ops.findIndex((o) => o.createContract);
  if (createIdx >= 0) {
    const op = ops[createIdx];
    const wasm = op.executable?.wasm ?? null;
    const created = typeof tx.returnValue === 'string' ? tx.returnValue : null;
    const openEvents = events.filter((e) => e.topics.length === 1 && e.topics[0] === 'open');
    if (wasm && ctx.knownChannelWasmHashes.has(wasm)) {
      const ev = [
        `R1: operation ${createIdx} is ${op.hostFunction} deploying wasm ${wasm}, which is in the known one-way-channel wasm list`,
        created ? `the transaction returned the new contract ID ${created}` : 'the transaction did not return a contract ID',
      ];
      const own = openEvents.find((e) => e.contractId === created);
      if (own && own.data && typeof own.data === 'object') {
        const d = own.data;
        ev.push(`contract ${short(created)} emitted 'open': from ${d.from}, to ${d.to}, token ${d.token}, amount ${d.amount} base units, refund_waiting_period ${d.refund_waiting_period} ledgers`);
      } else {
        ev.push(`no 'open' event from the created contract was found`);
      }
      ev.push('structural: this identifies a one-way-channel deployment; it does not prove MPP is used on top of it');
      return result('mpp_channel_open', 'structural', ev);
    }
    const ev = [`R1: operation ${createIdx} deploys ${wasm ? `wasm ${wasm}` : 'a non-wasm executable'}, which is not in the known one-way-channel wasm list`];
    if (openEvents.length) ev.push(`an 'open' event was emitted, but an event topic alone is not trusted (any contract can emit it)`);
    return result('contract_deploy', 'unclassified', ev);
  }

  // R2
  const lifecycle = events.filter((e) => e.contractId && ctx.knownChannels.has(e.contractId) && LIFECYCLE_TOPICS.has(e.topics[0]));
  if (lifecycle.length) {
    const channel = lifecycle[0].contractId;
    const ev = [`R2: contract ${channel} is a known channel (${ctx.knownChannels.get(channel)})`];
    const call = ops.find((o) => o.hostFunction === 'invoke_contract' && o.contract === channel);
    if (call) ev.push(`the transaction calls ${call.function}() on that channel`);
    for (const e of lifecycle) ev.push(`channel emitted '${e.topics[0]}' ${JSON.stringify(e.data)}`);
    ev.push('structural: settlement of a one-way-channel; the individual paid requests are off-chain and not visible here');
    return result('mpp_channel_close', 'structural', ev);
  }

  // R3 / R4
  const op = ops.length === 1 ? ops[0] : null;
  if (op && op.hostFunction === 'invoke_contract' && op.function === 'transfer') {
    const key = { chain: 'stellar', network: ctx.network, assetId: op.contract };
    if (!ctx.registry.has(key)) {
      return result('other', 'unclassified', [`R4: transfer() on contract ${op.contract}, which is not a registered asset on ${ctx.network}; the asset is not guessed`]);
    }
    const asset = ctx.registry.lookup(key);
    const [from, to, amount] = op.args || [];
    if (typeof from !== 'string' || typeof to !== 'string' || typeof amount !== 'string' || !DIGITS.test(amount)) {
      return result('other', 'unclassified', [`R4: transfer() on ${asset.symbol} SAC has unexpected arguments ${JSON.stringify(op.args)}`]);
    }
    const base = [`operation 0 calls transfer(${from}, ${to}, ${amount}) on the ${asset.symbol} SAC ${op.contract} (${amount} base units)`];
    const event = events.find((e) => e.contractId === op.contract && e.topics[0] === 'transfer' && e.topics[1] === from && e.topics[2] === to && String(e.data) === amount);
    base.push(event ? `the ${asset.symbol} SAC emitted a matching transfer event` : `no matching transfer event was emitted by the ${asset.symbol} SAC`);

    const fac = ctx.facilitatorAccounts;
    const facName = (a) => (ctx.facilitatorByAccount?.get(a) ? ` (${ctx.facilitatorByAccount.get(a)})` : '');
    const srcFac = fac.has(tx.sourceAccount);
    const feeFac = !!(tx.feeBump && tx.feeSourceAccount && fac.has(tx.feeSourceAccount));
    const auth = (op.auth || []).find((a) => ADDRESS_CREDENTIALS.has(a.credentials) && a.address === from);

    if (event && tx.feeBump && srcFac && feeFac && auth && from !== tx.sourceAccount) {
      return result('x402', 'probable', [
        `R3: fee bump whose fee source ${tx.feeSourceAccount} is a known facilitator account${facName(tx.feeSourceAccount)}`,
        `inner transaction source ${tx.sourceAccount} is a known facilitator account${facName(tx.sourceAccount)}`,
        `payer ${from} authorised the transfer with a Soroban '${auth.credentials}' credential, not as transaction source`,
        ...base,
        'probable, not confirmed: facilitator accounts are not exclusive to x402 and nothing on-chain names x402; only a matching receipt can confirm it',
      ]);
    }

    const sponsored = tx.feeBump || from !== tx.sourceAccount;
    const ev = [sponsored ? 'R4: SAC transfer submitted by a sponsor (no protocol marker)' : 'R4: plain SAC transfer', ...base];
    if (sponsored) {
      // Observed on 2026-12-24 for a sponsored MPP charge (server feePayer): fee bump + server account as inner
      // source + payer signs only an auth entry. x402 has the same shape; only the submitting accounts differ.
      ev.push(
        `sponsored submission: ${tx.feeBump ? `fee bump paid by ${tx.feeSourceAccount}, ` : ''}inner source ${tx.sourceAccount}${tx.sourceAccount === to ? ' (the payee itself)' : ''}; ` +
        `payer ${from} ${auth ? `authorised with a Soroban '${auth.credentials}' credential` : 'did not sign the envelope'}`,
        'this shape matches a sponsored MPP charge (server feePayer) and also x402; it is not labelled either way because the submitting accounts are not known facilitators',
      );
    }
    if (srcFac || (tx.feeSourceAccount && fac.has(tx.feeSourceAccount))) {
      const missing = [];
      if (!tx.feeBump) missing.push('it is not a fee bump');
      if (tx.feeBump && !feeFac) missing.push(`fee source ${tx.feeSourceAccount} is not a known facilitator account`);
      if (!srcFac) missing.push(`inner source ${tx.sourceAccount} is not a known facilitator account`);
      if (!auth) missing.push(`the payer did not authorise with an address credential`);
      if (!event) missing.push('no matching transfer event');
      ev.push(`a facilitator account is involved, but the x402 rule (R3) does not match: ${missing.join('; ')}`);
    }
    ev.push('no protocol marker on-chain; an MPP charge can only be confirmed by a matching merchant receipt');
    return result('transfer', 'unclassified', ev);
  }

  // R5
  const touched = ops.filter((o) => o.hostFunction === 'invoke_contract' && ctx.knownChannels.has(o.contract));
  const ev = [`R5: no rule matched; operations: ${ops.map((o) => (o.function ? `${o.type}:${o.function}` : o.type)).join(', ') || 'none'}`];
  for (const o of touched) ev.push(`calls ${o.function}() on known channel ${o.contract} without a close/withdraw/refund event`);
  return result('other', 'unclassified', ev);
}

/**
 * Payment fields for a classified transaction: asset key (registered assets only), amount (base units string),
 * payer, payee. Returns nulls when the class carries no single payment.
 */
export function extractPaymentFields(tx, classification, ctx) {
  const none = { asset: null, amount: null, payer: null, payee: null };
  const assetKey = (assetId) => {
    const key = { chain: 'stellar', network: ctx.network, assetId };
    return ctx.registry.has(key) ? key : null;
  };
  switch (classification.class) {
    case 'x402':
    case 'transfer': {
      const op = tx.operations[0];
      const [from, to, amount] = op.args;
      return { asset: assetKey(op.contract), amount, payer: from, payee: to };
    }
    case 'mpp_channel_open': {
      const created = tx.returnValue;
      const open = tx.events.find((e) => e.contractId === created && e.topics.length === 1 && e.topics[0] === 'open');
      if (!open || typeof open.data !== 'object') return { ...none, payee: created ?? null };
      return { asset: assetKey(open.data.token), amount: String(open.data.amount), payer: open.data.from, payee: created };
    }
    case 'mpp_channel_close': {
      const withdraws = tx.events.filter((e) => ctx.knownChannels.has(e.contractId) && e.topics[0] === 'withdraw');
      if (!withdraws.length) return none;
      const channel = withdraws[0].contractId;
      const to = withdraws[0].data.to;
      const total = withdraws.reduce((s, e) => s + BigInt(e.data.amount), 0n);
      const sac = tx.events.find((e) => e.topics[0] === 'transfer' && e.topics[1] === channel && e.topics[2] === to);
      return { asset: sac ? assetKey(sac.contractId) : null, amount: total.toString(), payer: channel, payee: to };
    }
    default:
      return none;
  }
}
