import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, extractPaymentFields, RULE_VERSION } from '../src/classify.js';
import { assetRegistry } from '../src/assets.js';
import { KNOWN_CHANNEL_WASM_HASHES } from '../src/config.js';
import { analysisFixture } from './helpers/fake-rpc.js';

const MERCHANT = 'GBWYBOKYYCUZB64KUGOKLTMKUV5FYZSTAVP43HZXRHMPBGQIJ3455U6I';
const AGENT = 'GBGJ2AOGHQR6OHV7TIYVD45OYR5UDPCWTJSLT6JGNX45UZLFLX3PNG4F';
const FAC_SOURCE = 'GC6CSXBV4C6RL3HEDTW57KXYXSSXKAWKGYDEOSATXM3XNKXSR2VRYN3K';
const FAC_FEE = 'GC5OLUZ4WANPN6VT7YGTK2SRMZG762KOVKJXHWIO4K57UBASO2FMNRET';
const CHANNEL = 'CDH63CA3AZ3APIOWVOTPXAMZN4YX2Q5KZCYJQ4VJSJ7AQPGPRXAFBEC2';
const XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

const ctx = (over = {}) => ({
  facilitatorAccounts: new Set([FAC_SOURCE, FAC_FEE]),
  facilitatorByAccount: new Map([[FAC_SOURCE, 'https://x402.org/facilitator'], [FAC_FEE, 'https://x402.org/facilitator']]),
  knownChannelWasmHashes: new Set(KNOWN_CHANNEL_WASM_HASHES),
  knownChannels: new Map([[CHANNEL, 'deployed from known wasm in 079443ea…']]),
  registry: assetRegistry,
  network: 'testnet',
  ...over,
});

const clone = (o) => structuredClone(o);
function deepFreeze(o) {
  if (o && typeof o === 'object') {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}
const has = (evidence, needle) => evidence.some((e) => e.includes(needle));

// ---- the five real spike fixtures ----

test('fixture: MPP charge pull -> transfer / unclassified', () => {
  const r = classify(analysisFixture('mpp-charge-pull'), ctx());
  assert.equal(r.class, 'transfer');
  assert.equal(r.tier, 'unclassified');
  assert.equal(r.ruleVersion, RULE_VERSION);
  assert.ok(has(r.evidence, 'R4: plain SAC transfer'));
  assert.ok(has(r.evidence, `transfer(${AGENT}, ${MERCHANT}, 1000000) on the XLM SAC`));
  assert.ok(has(r.evidence, 'matching transfer event'));
  assert.ok(has(r.evidence, 'only be confirmed by a matching merchant receipt'));
});

test('fixture: MPP charge push -> transfer / unclassified (indistinguishable from pull)', () => {
  const pull = classify(analysisFixture('mpp-charge-pull'), ctx());
  const push = classify(analysisFixture('mpp-charge-push'), ctx());
  assert.equal(push.class, 'transfer');
  assert.equal(push.tier, 'unclassified');
  assert.deepEqual(push.evidence, pull.evidence);
});

test('fixture: MPP session open -> mpp_channel_open / structural', () => {
  const r = classify(analysisFixture('mpp-session-open'), ctx({ knownChannels: new Map() }));
  assert.equal(r.class, 'mpp_channel_open');
  assert.equal(r.tier, 'structural');
  assert.ok(has(r.evidence, `deploying wasm ${KNOWN_CHANNEL_WASM_HASHES[0]}, which is in the known one-way-channel wasm list`));
  assert.ok(has(r.evidence, `new contract ID ${CHANNEL}`));
  assert.ok(has(r.evidence, `emitted 'open': from ${AGENT}, to ${MERCHANT}, token ${XLM}, amount 10000000`));
  assert.ok(has(r.evidence, 'does not prove MPP'));
});

test('fixture: MPP session close -> mpp_channel_close / structural', () => {
  const r = classify(analysisFixture('mpp-session-close'), ctx());
  assert.equal(r.class, 'mpp_channel_close');
  assert.equal(r.tier, 'structural');
  assert.ok(has(r.evidence, `contract ${CHANNEL} is a known channel`));
  assert.ok(has(r.evidence, 'calls close() on that channel'));
  for (const t of ['withdraw', 'close', 'refund']) assert.ok(has(r.evidence, `channel emitted '${t}'`), t);
});

test('fixture: x402 -> x402 / probable', () => {
  const r = classify(analysisFixture('x402'), ctx());
  assert.equal(r.class, 'x402');
  assert.equal(r.tier, 'probable');
  assert.ok(has(r.evidence, `fee source ${FAC_FEE} is a known facilitator account (https://x402.org/facilitator)`));
  assert.ok(has(r.evidence, `inner transaction source ${FAC_SOURCE} is a known facilitator account`));
  assert.ok(has(r.evidence, `payer ${AGENT} authorised the transfer with a Soroban 'address_v2' credential`));
  assert.ok(has(r.evidence, 'only a matching receipt can confirm'));
});

test('the classifier never returns "confirmed" and always explains itself', () => {
  for (const l of ['mpp-charge-pull', 'mpp-charge-push', 'mpp-session-open', 'mpp-session-close', 'x402']) {
    const r = classify(analysisFixture(l), ctx());
    assert.notEqual(r.tier, 'confirmed', l);
    assert.ok(r.evidence.length >= 2, l);
    assert.ok(r.evidence.every((e) => typeof e === 'string' && e.length > 0), l);
  }
});

test('payment fields per class', () => {
  assert.deepEqual(extractPaymentFields(analysisFixture('mpp-charge-pull'), { class: 'transfer' }, ctx()), {
    asset: { chain: 'stellar', network: 'testnet', assetId: XLM }, amount: '1000000', payer: AGENT, payee: MERCHANT,
  });
  assert.deepEqual(extractPaymentFields(analysisFixture('mpp-session-open'), { class: 'mpp_channel_open' }, ctx()), {
    asset: { chain: 'stellar', network: 'testnet', assetId: XLM }, amount: '10000000', payer: AGENT, payee: CHANNEL,
  });
  assert.deepEqual(extractPaymentFields(analysisFixture('mpp-session-close'), { class: 'mpp_channel_close' }, ctx()), {
    asset: { chain: 'stellar', network: 'testnet', assetId: XLM }, amount: '3000000', payer: CHANNEL, payee: MERCHANT,
  });
  assert.deepEqual(extractPaymentFields(analysisFixture('x402'), { class: 'x402' }, ctx()), {
    asset: { chain: 'stellar', network: 'testnet', assetId: XLM }, amount: '1000000', payer: AGENT, payee: MERCHANT,
  });
});

// ---- negative cases ----

test('negative: facilitator-looking source without a fee bump is a plain transfer', () => {
  const tx = clone(analysisFixture('mpp-charge-pull'));
  tx.sourceAccount = FAC_SOURCE; // a facilitator account sends a normal, non-fee-bump transaction
  tx.operations[0].auth = [{ credentials: 'address_v2', address: AGENT, signatureExpirationLedger: 1 }];
  const r = classify(tx, ctx());
  assert.equal(r.class, 'transfer');
  assert.equal(r.tier, 'unclassified');
  assert.ok(has(r.evidence, 'x402 rule (R3) does not match: it is not a fee bump'));
});

test('negative: unknown wasm hash is a contract_deploy, and the open event is not trusted', () => {
  const tx = clone(analysisFixture('mpp-session-open'));
  tx.operations[0].executable.wasm = 'ab'.repeat(32);
  const r = classify(tx, ctx({ knownChannels: new Map() }));
  assert.equal(r.class, 'contract_deploy');
  assert.equal(r.tier, 'unclassified');
  assert.ok(has(r.evidence, `wasm ${'ab'.repeat(32)}, which is not in the known one-way-channel wasm list`));
  assert.ok(has(r.evidence, 'an event topic alone is not trusted'));
});

test('negative: x402 shape where only the fee source is a facilitator', () => {
  const r = classify(analysisFixture('x402'), ctx({ facilitatorAccounts: new Set([FAC_FEE]) }));
  assert.equal(r.class, 'transfer');
  assert.ok(has(r.evidence, `inner source ${FAC_SOURCE} is not a known facilitator account`));
});

test('negative: x402 shape with an empty facilitator list', () => {
  const r = classify(analysisFixture('x402'), ctx({ facilitatorAccounts: new Set() }));
  assert.equal(r.class, 'transfer');
  assert.equal(r.tier, 'unclassified');
});

test('negative: fee bump by facilitators but payer did not sign an address credential', () => {
  const tx = clone(analysisFixture('x402'));
  tx.operations[0].auth = [{ credentials: 'source_account', address: null, signatureExpirationLedger: null }];
  const r = classify(tx, ctx());
  assert.equal(r.class, 'transfer');
  assert.ok(has(r.evidence, 'the payer did not authorise with an address credential'));
});

test('negative: close/withdraw/refund events from a channel we do not know', () => {
  const r = classify(analysisFixture('mpp-session-close'), ctx({ knownChannels: new Map() }));
  assert.equal(r.class, 'other');
  assert.equal(r.tier, 'unclassified');
});

test('negative: transfer on an unregistered contract is not guessed', () => {
  const tx = clone(analysisFixture('mpp-charge-pull'));
  tx.operations[0].contract = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
  const r = classify(tx, ctx());
  assert.equal(r.class, 'other');
  assert.ok(has(r.evidence, 'not a registered asset'));
});

test('negative: transfer without the matching SAC event stays unclassified and says so', () => {
  const tx = clone(analysisFixture('x402'));
  tx.events = [];
  const r = classify(tx, ctx());
  assert.equal(r.class, 'transfer');
  assert.ok(has(r.evidence, 'no matching transfer event'));
});

test('negative: failed transaction', () => {
  const tx = clone(analysisFixture('x402'));
  tx.status = 'FAILED';
  const r = classify(tx, ctx());
  assert.equal(r.class, 'failed');
  assert.equal(r.tier, 'unclassified');
});

test('classifier is pure: does not mutate input and is deterministic', () => {
  for (const l of ['mpp-charge-pull', 'mpp-session-open', 'mpp-session-close', 'x402']) {
    const tx = deepFreeze(clone(analysisFixture(l)));
    assert.deepEqual(classify(tx, ctx()), classify(tx, ctx()));
  }
  assert.throws(() => classify({}, ctx()), TypeError);
});

test('fixture: sponsored MPP charge (server feePayer) -> transfer / unclassified, NOT x402, sponsorship in evidence', () => {
  const tx = analysisFixture('mpp-charge-sponsored');
  const SPARE = 'GASOZGJHFK5P53X7DBXGD77UQI25NPTJDJZZYT4TLX6BSS3MMHCX3E7B';
  assert.equal(tx.feeBump, true);
  assert.equal(tx.feeSourceAccount, SPARE);
  assert.equal(tx.sourceAccount, MERCHANT);
  const r = classify(tx, ctx());
  assert.equal(r.class, 'transfer');
  assert.equal(r.tier, 'unclassified');
  assert.ok(has(r.evidence, 'R4: SAC transfer submitted by a sponsor'));
  assert.ok(has(r.evidence, `fee bump paid by ${SPARE}, inner source ${MERCHANT} (the payee itself)`));
  assert.ok(has(r.evidence, `payer ${AGENT} authorised with a Soroban 'address' credential`));
  assert.ok(has(r.evidence, 'matches a sponsored MPP charge'));
  // If the sponsor's accounts WERE in the facilitator list, the same tx would be read as x402: the label depends
  // entirely on who submitted it. This is the documented limit, not a classifier bug.
  const asIfFacilitator = classify(tx, ctx({ facilitatorAccounts: new Set([SPARE, MERCHANT]) }));
  assert.equal(asIfFacilitator.class, 'x402');
  assert.equal(asIfFacilitator.tier, 'probable', 'never confirmed without a receipt, even then');
});

test('unsponsored transfers keep the plain wording', () => {
  const r = classify(analysisFixture('mpp-charge-pull'), ctx());
  assert.ok(has(r.evidence, 'R4: plain SAC transfer'));
  assert.ok(!has(r.evidence, 'sponsored submission'));
});
