// Spike B1: MPP charge on Stellar TESTNET (native XLM via its SAC token contract).
// Usage: node --env-file=.env scripts/spike/mpp-charge.js [pull|push]
// Server (merchant) and client (agent) run in this one process. Secrets are never printed or saved.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { Keypair } from '@stellar/stellar-sdk';
import { Receipt } from 'mppx';
import { Mppx as ServerMppx, Store, stellar as stellarServer } from '@stellar/mpp/charge/server';
import { Mppx as ClientMppx, stellar as stellarClient } from '@stellar/mpp/charge/client';
import { XLM_SAC_TESTNET, STELLAR_TESTNET, SOROBAN_RPC_URLS } from '@stellar/mpp';

const mode = process.argv[2] === 'push' ? 'push' : 'pull';
const { MERCHANT_PUBLIC, AGENT_SECRET } = process.env;
if (!MERCHANT_PUBLIC || !AGENT_SECRET) throw new Error('MERCHANT_PUBLIC and AGENT_SECRET must be set in .env');

const rpcUrl = SOROBAN_RPC_URLS[STELLAR_TESTNET];
const agent = Keypair.fromSecret(AGENT_SECRET);
const AMOUNT = '0.1'; // human-readable XLM, converted by the package using 7 decimals (1000000 stroops)

// ---- Server: merchant gets paid ----
const mppx = ServerMppx.create({
  secretKey: randomBytes(32).toString('hex'), // per-run HMAC secret for challenges, not a Stellar key
  methods: [
    stellarServer.charge({
      recipient: MERCHANT_PUBLIC,
      currency: XLM_SAC_TESTNET,
      network: STELLAR_TESTNET,
      rpcUrl,
      store: Store.memory(),
    }),
  ],
});

const server = http.createServer(async (req, res) => {
  try {
    const webReq = new Request(`http://localhost:${server.address().port}${req.url}`, {
      method: req.method,
      headers: new Headers(req.headers),
    });
    const result = await mppx.charge({ amount: AMOUNT, description: 'OrbitScope spike: paid endpoint' })(webReq);
    const out = result.status === 402 ? result.challenge : result.withReceipt(Response.json({ message: 'payment verified', mode }));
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

// ---- Client: agent pays ----
const client = ClientMppx.create({
  methods: [
    stellarClient.charge({
      keypair: agent,
      mode,
      rpcUrl,
      onProgress: (e) => console.log('  client event:', e.type, e.hash ? `hash=${e.hash}` : ''),
    }),
  ],
  polyfill: false,
});

console.log(`MPP charge (${mode}) | merchant ${MERCHANT_PUBLIC} | agent ${agent.publicKey()} | token ${XLM_SAC_TESTNET}`);
try {
  const response = await client.fetch(url);
  console.log('HTTP status:', response.status);
  console.log('body:', await response.text());
  const receipt = Receipt.fromResponse(response);
  console.log('receipt:', JSON.stringify(receipt));
  mkdirSync('docs/spike-raw', { recursive: true });
  writeFileSync(`docs/spike-raw/mpp-charge-${mode}.receipt.json`, JSON.stringify(receipt, null, 2) + '\n', 'utf8');
  console.log('saved docs/spike-raw/mpp-charge-' + mode + '.receipt.json');
} finally {
  server.close();
}
