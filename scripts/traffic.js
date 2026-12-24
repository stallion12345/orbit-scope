// npm run traffic — synthetic traffic on Stellar TESTNET (needs funded MERCHANT_* and AGENT_* keys in .env).
// Runs the demo merchant + agent and makes a small number of REAL testnet payments, all tagged origin='synthetic':
//   2 MPP charges (pull, push), 1 MPP charge whose receipt deliberately misreports the amount,
//   1 MPP session (channel open, 4 paid requests, close), 1 x402 payment via the x402.org facilitator,
// plus injected receipt faults: a receipt for a nonexistent tx hash and a duplicate claim on a real charge.
// Then it ingests the new transactions, derives and reconciles.
// Budget: refuses to start if the planned outflow exceeds TRAFFIC_BUDGET_XLM (default 3) or the agent cannot
// afford it plus a 2 XLM reserve. Safe to re-run: each run makes new payments; receipts are idempotent.
import { createHash, randomBytes } from 'node:crypto';
import { Keypair, Address, Networks, Operation, TransactionBuilder, BASE_FEE, nativeToScVal, scValToNative, xdr, rpc } from '@stellar/stellar-sdk';
import { Mppx as ChargeClient, stellar as chargeClient } from '@stellar/mpp/charge/client';
import { Mppx as ChannelClient, stellar as channelClient } from '@stellar/mpp/channel/client';
import { close as closeChannel } from '@stellar/mpp/channel/server';
import { XLM_SAC_TESTNET, STELLAR_TESTNET, SOROBAN_RPC_URLS, HORIZON_URLS } from '@stellar/mpp';
import { x402Client, wrapFetchWithPayment } from '@x402/fetch';
import { createEd25519Signer, STELLAR_TESTNET_CAIP2 } from '@x402/stellar';
import { ExactStellarScheme } from '@x402/stellar/exact/client';
import { openDb } from '../src/db.js';
import { startApi } from '../src/api.js';
import { loadWatchConfig } from '../src/watch.js';
import { makeDeriver } from '../src/derive.js';
import { ingestHash } from '../src/ingest.js';
import { reconcileOnline } from '../src/reconcile-run.js';
import { startMerchant, PRICE_BASE_UNITS } from '../src/demo/merchant.js';
import { DEFAULT_CHANNEL_WASM_HASH } from '../src/config.js';
import { formatAmount } from '../src/amount.js';
import { xlmToStroops } from '../src/xlm.js';

const ORIGIN = 'synthetic';
const SESSION_REQUESTS = 4;
const DEPOSIT = 10000000n; // 1 XLM into the channel; unused part is refunded at close
const REFUND_WAITING_PERIOD = 5;
const PRICE = BigInt(PRICE_BASE_UNITS);
const FEE_ALLOWANCE = 2000000n; // 0.2 XLM for all network fees
const PLANNED = 3n * PRICE + PRICE + DEPOSIT + FEE_ALLOWANCE; // gross outflow before the channel refund
const RESERVE = 20000000n; // keep at least 2 XLM in the agent account
const BUDGET = xlmToStroops(process.env.TRAFFIC_BUDGET_XLM || '3');
const fmt = (n) => formatAmount(n.toString(), 7, { symbol: 'XLM' });

const need = ['MERCHANT_PUBLIC', 'MERCHANT_SECRET', 'AGENT_SECRET'].filter((k) => !process.env[k] || process.env[k].includes('_YOUR_'));
if (need.length) throw new Error(`missing ${need.join(', ')} in .env (live mode). Run npm run doctor.`);
const merchant = Keypair.fromSecret(process.env.MERCHANT_SECRET);
const agent = Keypair.fromSecret(process.env.AGENT_SECRET);
if (merchant.publicKey() !== process.env.MERCHANT_PUBLIC) throw new Error('MERCHANT_PUBLIC does not match MERCHANT_SECRET');

const rpcUrl = SOROBAN_RPC_URLS[STELLAR_TESTNET];
const soroban = new rpc.Server(rpcUrl);

async function xlmBalance(account) {
  const res = await fetch(`${HORIZON_URLS[STELLAR_TESTNET]}/accounts/${account}`);
  if (!res.ok) throw new Error(`Horizon account lookup failed: HTTP ${res.status}`);
  const native = (await res.json()).balances.find((b) => b.asset_type === 'native');
  return xlmToStroops(native.balance);
}

async function sendAndWait(tx) {
  const sent = await soroban.sendTransaction(tx);
  if (sent.status === 'ERROR') throw new Error(`send failed: ${sent.errorResult?.toXDR?.('base64')}`);
  for (let i = 0; i < 40; i++) {
    const r = await soroban.getTransaction(sent.hash);
    if (r.status !== 'NOT_FOUND') {
      if (r.status !== 'SUCCESS') throw new Error(`tx ${sent.hash} ended ${r.status}`);
      return { hash: sent.hash, result: r };
    }
    await new Promise((res) => setTimeout(res, 1000));
  }
  throw new Error(`timeout waiting for ${sent.hash}`);
}

async function retry(label, fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= 3) throw e;
      console.log(`  ${label} attempt ${attempt} failed (${e.message}); retrying`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

// ---- budget guard ----
const before = await xlmBalance(agent.publicKey());
console.log(`agent ${agent.publicKey()} balance ${fmt(before)}; planned outflow ${fmt(PLANNED)}; budget ${fmt(BUDGET)}`);
if (PLANNED > BUDGET) throw new Error(`planned outflow ${fmt(PLANNED)} exceeds TRAFFIC_BUDGET_XLM ${fmt(BUDGET)}`);
if (before < PLANNED + RESERVE) throw new Error(`agent balance too low: needs ${fmt(PLANNED + RESERVE)} (planned + reserve)`);

// ---- channel code must still be live (npm run ensure:wasm) ----
const codeKey = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(DEFAULT_CHANNEL_WASM_HASH, 'hex') }));
const code = await soroban.getLedgerEntries(codeKey);
if (!code.entries.length || code.entries[0].liveUntilLedgerSeq - code.latestLedger < 1000) {
  throw new Error('channel wasm is expired or close to expiry; run npm run ensure:wasm first');
}

const store = openDb();
const watch = loadWatchConfig();
const deriver = makeDeriver(store, watch);
const api = process.env.ORBITSCOPE_API_URL ? { url: process.env.ORBITSCOPE_API_URL, server: null } : await startApi(store, { port: 0, merchants: watch.merchants });
console.log(`receipts go to ${api.url}`);

const hashes = [];
let shop;
try {
  // ---- open a channel (agent = funder, merchant = recipient) ----
  const commitKey = Keypair.random(); // per-run, memory only
  const agentAccount = await soroban.getAccount(agent.publicKey());
  const deploy = new TransactionBuilder(agentAccount, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.createCustomContract({
      address: Address.fromString(agent.publicKey()),
      wasmHash: Buffer.from(DEFAULT_CHANNEL_WASM_HASH, 'hex'),
      salt: randomBytes(32),
      constructorArgs: [
        Address.fromString(XLM_SAC_TESTNET).toScVal(),
        Address.fromString(agent.publicKey()).toScVal(),
        xdr.ScVal.scvBytes(commitKey.rawPublicKey()),
        Address.fromString(merchant.publicKey()).toScVal(),
        nativeToScVal(DEPOSIT, { type: 'i128' }),
        nativeToScVal(REFUND_WAITING_PERIOD, { type: 'u32' }),
      ],
    }))
    .setTimeout(120)
    .build();
  const prepared = await soroban.prepareTransaction(deploy);
  prepared.sign(agent);
  const opened = await sendAndWait(prepared);
  const channelId = Address.fromScVal(opened.result.returnValue).toString();
  hashes.push(opened.hash);
  console.log(`channel open ${opened.hash} -> ${channelId}`);

  shop = await startMerchant({ merchant: merchant.publicKey(), channelId, commitmentPublicKey: commitKey.publicKey(), apiUrl: api.url, origin: ORIGIN, log: (m) => console.log(`  [merchant] ${m}`) });

  // ---- MPP charges ----
  const chargeHash = async (mode, path) => {
    let hash = null;
    const client = ChargeClient.create({ polyfill: false, methods: [chargeClient.charge({ keypair: agent, mode, rpcUrl })] });
    const res = await retry(`charge ${path}`, () => client.fetch(`${shop.url}${path}`));
    if (res.status !== 200) throw new Error(`charge ${path} -> HTTP ${res.status}`);
    hash = (await import('mppx')).Receipt.fromResponse(res).reference;
    hashes.push(hash);
    console.log(`charge ${mode} ${path} ${hash}`);
    return hash;
  };
  const charge1 = await chargeHash('pull', '/charge');
  await chargeHash('push', '/charge');
  await chargeHash('pull', '/charge-misreport');

  // ---- MPP session: several paid requests ----
  const session = ChannelClient.create({ polyfill: false, methods: [channelClient.channel({ commitmentKey: commitKey, allowedChannels: [channelId], rpcUrl, sourceAccount: agent.publicKey() })] });
  for (let i = 1; i <= SESSION_REQUESTS; i++) {
    const res = await retry(`session request ${i}`, () => session.fetch(`${shop.url}/session`));
    if (res.status !== 200) throw new Error(`session request ${i} -> HTTP ${res.status}`);
    console.log(`session request ${i}: HTTP 200`);
  }
  const total = BigInt(SESSION_REQUESTS) * PRICE;
  const merchantAccount = await soroban.getAccount(merchant.publicKey());
  const sim = await soroban.simulateTransaction(new TransactionBuilder(merchantAccount, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({ contract: channelId, function: 'prepare_commitment', args: [nativeToScVal(total, { type: 'i128' })] }))
    .setTimeout(60).build());
  if (rpc.Api.isSimulationError(sim)) throw new Error(`prepare_commitment failed: ${sim.error}`);
  const signature = commitKey.sign(Buffer.from(scValToNative(sim.result.retval)));
  const closeHash = await closeChannel({ channel: channelId, amount: total, signature: new Uint8Array(signature), feePayer: { envelopeSigner: merchant }, network: STELLAR_TESTNET });
  hashes.push(closeHash);
  console.log(`channel close ${closeHash}`);

  // ---- x402 ----
  const signer = createEd25519Signer(process.env.AGENT_SECRET, STELLAR_TESTNET_CAIP2);
  const x402 = x402Client.fromConfig({
    schemes: [{ network: STELLAR_TESTNET_CAIP2, client: new ExactStellarScheme(signer) }],
    spendControls: { allowedAssets: [{ network: STELLAR_TESTNET_CAIP2, asset: XLM_SAC_TESTNET, maxAmountPerPayment: PRICE_BASE_UNITS }] },
  });
  const xres = await wrapFetchWithPayment(fetch, x402)(`${shop.url}/x402`);
  const xbody = await xres.json();
  if (xres.status !== 200 || !xbody.transaction) throw new Error(`x402 -> HTTP ${xres.status}`);
  hashes.push(xbody.transaction);
  console.log(`x402 ${xbody.transaction}`);

  // ---- injected receipt faults ----
  const nonexistent = createHash('sha256').update('orbitscope synthetic fault: nonexistent tx').digest('hex');
  await shop.report({ protocol: 'mpp-charge', amount: PRICE_BASE_UNITS, reference: nonexistent, resource: '/charge', receiptId: 'synthetic-fault:nonexistent-tx' });
  await shop.report({ protocol: 'mpp-charge', amount: PRICE_BASE_UNITS, reference: charge1, resource: '/charge', receiptId: `synthetic-fault:duplicate:${charge1}` });
  await shop.flushReports();
} finally {
  shop?.server.close();
}

// ---- ingest, derive, reconcile ----
for (const h of hashes) {
  const r = await retry(`ingest ${h.slice(0, 10)}`, () => ingestHash(store, h, { origin: ORIGIN, onStored: (x) => deriver.deriveTx(x) }));
  if (r.status !== 'stored') throw new Error(`ingest ${h}: ${r.status}`);
}
await reconcileOnline(store, { merchants: watch.merchants, deriver });

const after = await xlmBalance(agent.publicKey());
console.log('');
console.log(`agent spent ${fmt(before - after)} (budget ${fmt(BUDGET)}, planned gross ${fmt(PLANNED)}, channel refund comes back at close)`);
console.log('reconciliation of this run:');
const runHashes = new Set(hashes);
for (const r of store.listReconciliation()) {
  const ref = store.getReceipt(r.subject_id)?.reference;
  const mine = (r.subject_type === 'receipt' && store.getReceipt(r.subject_id)?.origin === ORIGIN) || runHashes.has(r.subject_id) || runHashes.has(ref) || (r.subject_type === 'channel' && store.getChannel(r.subject_id)?.origin === ORIGIN);
  if (mine) console.log(`  ${r.subject_type.padEnd(7)} ${r.subject_id.slice(0, 60).padEnd(60)} ${r.status}`);
}
if (api.server) api.server.close();
store.close();
