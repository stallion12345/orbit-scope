// Spike B2: MPP session (channel) on Stellar TESTNET, native XLM via its SAC.
// Deploys a one-way-channel from an ALREADY UPLOADED wasm hash (no Rust, no build), makes 3 paid
// requests with off-chain commitments, then the merchant closes the channel on-chain.
// Usage: node --env-file=.env scripts/spike/mpp-session.js
// Secrets are never printed or saved. The commitment key is generated per run and kept in memory only.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { Address, Keypair, Networks, Operation, TransactionBuilder, BASE_FEE, nativeToScVal, scValToNative, xdr, rpc } from '@stellar/stellar-sdk';
import { Receipt } from 'mppx';
import { Mppx as ServerMppx, Store, stellar as stellarServer, close as closeChannel } from '@stellar/mpp/channel/server';
import { Mppx as ClientMppx, stellar as stellarClient } from '@stellar/mpp/channel/client';
import { XLM_SAC_TESTNET, STELLAR_TESTNET, SOROBAN_RPC_URLS } from '@stellar/mpp';
import { DEFAULT_CHANNEL_WASM_HASH } from '../../src/config.js';

// Wasm hash published in the official stellar-mpp-sdk channel demo output (verified on testnet with inspect-wasm.js).
// Run `npm run ensure:wasm` first so the code entry has not expired.
const WASM_HASH = process.env.CHANNEL_WASM_HASH || DEFAULT_CHANNEL_WASM_HASH;
const DEPOSIT = 10000000n; // 1 XLM in stroops
const REFUND_WAITING_PERIOD = 5; // ledgers
const PRICE = '0.1'; // XLM per request (1000000 stroops)
const REQUESTS = 3;

const { MERCHANT_SECRET, AGENT_SECRET } = process.env;
if (!MERCHANT_SECRET || !AGENT_SECRET) throw new Error('MERCHANT_SECRET and AGENT_SECRET must be set in .env');
const merchant = Keypair.fromSecret(MERCHANT_SECRET); // recipient ("to")
const agent = Keypair.fromSecret(AGENT_SECRET); // funder ("from")
const commitKey = Keypair.random(); // ed25519 commitment key, memory only

const rpcUrl = SOROBAN_RPC_URLS[STELLAR_TESTNET];
const sorobanRpc = new rpc.Server(rpcUrl);

async function sendAndWait(tx) {
  const sent = await sorobanRpc.sendTransaction(tx);
  if (sent.status === 'ERROR') throw new Error(`send failed: ${JSON.stringify(sent.errorResult?.toXDR?.('base64') ?? sent)}`);
  for (let i = 0; i < 40; i++) {
    const r = await sorobanRpc.getTransaction(sent.hash);
    if (r.status !== 'NOT_FOUND') {
      if (r.status !== 'SUCCESS') throw new Error(`tx ${sent.hash} ended ${r.status}`);
      return { hash: sent.hash, result: r };
    }
    await new Promise((r2) => setTimeout(r2, 1000));
  }
  throw new Error(`timeout waiting for ${sent.hash}`);
}

// ---- 1. OPEN: deploy the channel from the existing wasm hash; the constructor takes the deposit ----
console.log(`MPP session | funder(agent) ${agent.publicKey()} | recipient(merchant) ${merchant.publicKey()}`);
console.log(`wasm hash ${WASM_HASH} | token ${XLM_SAC_TESTNET}`);
const agentAccount = await sorobanRpc.getAccount(agent.publicKey());
const deployTx = new TransactionBuilder(agentAccount, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
  .addOperation(
    Operation.createCustomContract({
      address: Address.fromString(agent.publicKey()),
      wasmHash: Buffer.from(WASM_HASH, 'hex'),
      salt: randomBytes(32),
      constructorArgs: [
        Address.fromString(XLM_SAC_TESTNET).toScVal(), // token
        Address.fromString(agent.publicKey()).toScVal(), // from
        xdr.ScVal.scvBytes(commitKey.rawPublicKey()), // commitment_key
        Address.fromString(merchant.publicKey()).toScVal(), // to
        nativeToScVal(DEPOSIT, { type: 'i128' }), // amount
        nativeToScVal(REFUND_WAITING_PERIOD, { type: 'u32' }), // refund_waiting_period
      ],
    }),
  )
  .setTimeout(120)
  .build();
const preparedDeploy = await sorobanRpc.prepareTransaction(deployTx);
preparedDeploy.sign(agent);
const deployed = await sendAndWait(preparedDeploy);
const channelId = Address.fromScVal(deployed.result.returnValue).toString();
console.log('OPEN  tx hash:', deployed.hash);
console.log('channel contract ID:', channelId);

// ---- 2. SESSION: 3 paid requests, off-chain commitments, no on-chain transactions ----
const mppx = ServerMppx.create({
  secretKey: randomBytes(32).toString('hex'), // per-run HMAC secret for challenges, not a Stellar key
  methods: [
    stellarServer.channel({
      channel: channelId,
      commitmentKey: commitKey.publicKey(),
      network: STELLAR_TESTNET,
      rpcUrl,
      sourceAccount: merchant.publicKey(),
      store: Store.memory(),
      checkOnChainState: false, // this wasm build has no deposited/withdrawn getters
    }),
  ],
});
const server = http.createServer(async (req, res) => {
  try {
    const webReq = new Request(`http://localhost:${server.address().port}${req.url}`, { method: req.method, headers: new Headers(req.headers) });
    const result = await mppx.channel({ amount: PRICE, description: 'OrbitScope spike: channel request' })(webReq);
    const out = result.status === 402 ? result.challenge : result.withReceipt(Response.json({ message: 'channel commitment verified' }));
    out.headers.forEach((v, k) => res.setHeader(k, v));
    res.statusCode = out.status;
    res.end(await out.text());
  } catch (e) {
    console.error('server error:', e.message);
    res.statusCode = 500;
    res.end('server error');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/paid`;

const client = ClientMppx.create({
  methods: [
    stellarClient.channel({
      commitmentKey: commitKey,
      allowedChannels: [channelId], // required by the package: only sign for the channel we just opened
      rpcUrl,
      sourceAccount: agent.publicKey(),
      onProgress: (e) => console.log('  client event:', e.type, e.cumulativeAmount !== undefined ? `cumulative=${e.cumulativeAmount}` : ''),
    }),
  ],
  polyfill: false,
});

const receipts = [];
try {
  for (let i = 1; i <= REQUESTS; i++) {
    // The client's prepare_commitment simulation failed intermittently with a transport error on this
    // network. A failed simulation happens before signing, so retrying does not change the cumulative amount.
    let response;
    for (let attempt = 1; ; attempt++) {
      try {
        response = await client.fetch(url);
        break;
      } catch (e) {
        if (attempt >= 3) throw e;
        console.log(`  request ${i} attempt ${attempt} failed (${e.message}); retrying in 2s`);
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    console.log(`request ${i}: HTTP ${response.status}`);
    if (response.status !== 200) throw new Error(`request ${i} failed: ${await response.text()}`);
    const receipt = Receipt.fromResponse(response);
    console.log('  receipt:', JSON.stringify(receipt));
    receipts.push(receipt);
  }
} finally {
  server.close();
}

// ---- 3. CLOSE: merchant closes with the highest cumulative commitment ----
// The last commitment is deterministic: ed25519 signature over prepare_commitment(total) by the commitment key.
const total = BigInt(REQUESTS) * 1000000n;
const merchantAccount = await sorobanRpc.getAccount(merchant.publicKey());
const simTx = new TransactionBuilder(merchantAccount, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.invokeContractFunction({ contract: channelId, function: 'prepare_commitment', args: [nativeToScVal(total, { type: 'i128' })] }))
  .setTimeout(60)
  .build();
const sim = await sorobanRpc.simulateTransaction(simTx);
if (rpc.Api.isSimulationError(sim)) throw new Error(`prepare_commitment simulation failed: ${sim.error}`);
const commitmentBytes = Buffer.from(scValToNative(sim.result.retval));
const signature = commitKey.sign(commitmentBytes);
const closeHash = await closeChannel({
  channel: channelId,
  amount: total,
  signature: new Uint8Array(signature),
  feePayer: { envelopeSigner: merchant },
  network: STELLAR_TESTNET,
});
console.log('CLOSE tx hash:', closeHash);

mkdirSync('docs/spike-raw', { recursive: true });
const run = {
  network: 'testnet',
  token: XLM_SAC_TESTNET,
  wasmHash: WASM_HASH,
  channelContractId: channelId,
  funder: agent.publicKey(),
  recipient: merchant.publicKey(),
  commitmentPublicKey: commitKey.publicKey(),
  depositStroops: DEPOSIT.toString(),
  refundWaitingPeriodLedgers: REFUND_WAITING_PERIOD,
  pricePerRequestStroops: '1000000',
  requests: receipts,
  closeAmountStroops: total.toString(),
  openTxHash: deployed.hash,
  closeTxHash: closeHash,
  openExplorer: `https://stellar.expert/explorer/testnet/tx/${deployed.hash}`,
  closeExplorer: `https://stellar.expert/explorer/testnet/tx/${closeHash}`,
};
writeFileSync('docs/spike-raw/mpp-session.run.json', JSON.stringify(run, null, 2) + '\n', 'utf8');
console.log('saved docs/spike-raw/mpp-session.run.json');
