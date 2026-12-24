// Spike (Task 10): ONE sponsored MPP charge on Stellar TESTNET. The server has feePayer configured
// (per the @stellar/mpp README "Fee sponsorship and fee bumping"):
//   envelopeSigner = merchant account (server rebuilds the tx with its own account as source and signs the envelope)
//   feeBumpSigner  = spare account   (server wraps the sponsored tx in a FeeBumpTransaction)
// The agent only signs Soroban auth entries (pull mode is required with feePayer).
// Usage: node --env-file=.env scripts/spike/mpp-charge-sponsored.js
// Secrets are never printed or saved.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { Keypair, rpc } from '@stellar/stellar-sdk';

// SPIKE-ONLY COMPATIBILITY SHIM (found on 2026-12-24): in the sponsored path the @stellar/mpp 0.7.1 charge client calls
// rpc.Server.getLatestLedger(), and @stellar/stellar-sdk 15.1.0 (required by @stellar/mpp) fails to decode the
// Protocol 30 testnet ledger header ("unknown StellarValueType member for value 3"). The client only reads
// `.sequence`, so answer from the raw JSON-RPC result without decoding the header XDR. This does not touch the
// transaction itself. @stellar/mpp uses the same (deduped) SDK instance, so patching the prototype reaches it.
rpc.Server.prototype.getLatestLedger = async function getLatestLedgerRaw() {
  const res = await fetch(this.serverURL.toString(), {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLatestLedger' }),
  });
  const { result, error } = await res.json();
  if (error) throw new Error(`getLatestLedger: ${JSON.stringify(error)}`);
  return { id: result.id, sequence: result.sequence, protocolVersion: result.protocolVersion };
};
import { Receipt } from 'mppx';
import { Mppx as ServerMppx, Store, stellar as stellarServer } from '@stellar/mpp/charge/server';
import { Mppx as ClientMppx, stellar as stellarClient } from '@stellar/mpp/charge/client';
import { XLM_SAC_TESTNET, STELLAR_TESTNET, SOROBAN_RPC_URLS } from '@stellar/mpp';

const { MERCHANT_SECRET, AGENT_SECRET, SPARE_SECRET } = process.env;
if (!MERCHANT_SECRET || !AGENT_SECRET || !SPARE_SECRET) throw new Error('MERCHANT_SECRET, AGENT_SECRET and SPARE_SECRET must be set in .env');
const merchant = Keypair.fromSecret(MERCHANT_SECRET);
const agent = Keypair.fromSecret(AGENT_SECRET);
const spare = Keypair.fromSecret(SPARE_SECRET);
const rpcUrl = SOROBAN_RPC_URLS[STELLAR_TESTNET];
const AMOUNT = '0.1'; // 1000000 base units

const mppx = ServerMppx.create({
  secretKey: randomBytes(32).toString('hex'), // per-run challenge HMAC secret, not a Stellar key
  methods: [
    stellarServer.charge({
      recipient: merchant.publicKey(),
      currency: XLM_SAC_TESTNET,
      network: STELLAR_TESTNET,
      rpcUrl,
      store: Store.memory(),
      feePayer: { envelopeSigner: merchant, feeBumpSigner: spare },
    }),
  ],
});

const server = http.createServer(async (req, res) => {
  try {
    const webReq = new Request(`http://localhost:${server.address().port}${req.url}`, { method: req.method, headers: new Headers(req.headers) });
    const result = await mppx.charge({ amount: AMOUNT, description: 'OrbitScope spike: sponsored charge' })(webReq);
    const out = result.status === 402 ? result.challenge : result.withReceipt(Response.json({ message: 'payment verified', sponsored: true }));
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

const client = ClientMppx.create({
  methods: [stellarClient.charge({ keypair: agent, mode: 'pull', rpcUrl, onProgress: (e) => console.log('  client event:', e.type) })],
  polyfill: false,
});

console.log(`sponsored MPP charge | merchant(envelope) ${merchant.publicKey()} | fee bump ${spare.publicKey()} | agent ${agent.publicKey()}`);
try {
  const response = await client.fetch(`http://127.0.0.1:${server.address().port}/paid`);
  console.log('HTTP status:', response.status);
  console.log('body:', await response.text());
  const receipt = Receipt.fromResponse(response);
  console.log('receipt:', JSON.stringify(receipt));
  console.log('Transaction hash:', receipt.reference);
  console.log(`Explorer: https://stellar.expert/explorer/testnet/tx/${receipt.reference}`);
  mkdirSync('docs/spike-raw', { recursive: true });
  writeFileSync('docs/spike-raw/mpp-charge-sponsored.receipt.json', JSON.stringify(receipt, null, 2) + '\n', 'utf8');
} finally {
  server.close();
}
