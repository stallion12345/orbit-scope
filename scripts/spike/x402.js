// Spike B3: x402 "exact" scheme on Stellar TESTNET, settled by the public x402.org facilitator
// (the @x402/core default facilitator URL; no account, API key or payment needed).
// Paid in native XLM via its SAC token contract (no trustline needed).
// Usage: node --env-file=.env scripts/spike/x402.js
// Secrets are never printed or saved.
import http from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { x402ResourceServer, HTTPFacilitatorClient } from '@x402/core/server';
import { encodePaymentRequiredHeader, decodePaymentSignatureHeader, encodePaymentResponseHeader } from '@x402/core/http';
import { x402Client, wrapFetchWithPayment, decodePaymentResponseHeader } from '@x402/fetch';
import { createEd25519Signer, STELLAR_TESTNET_CAIP2 } from '@x402/stellar';
import { ExactStellarScheme as ServerScheme } from '@x402/stellar/exact/server';
import { ExactStellarScheme as ClientScheme } from '@x402/stellar/exact/client';
import { XLM_SAC_TESTNET } from '@stellar/mpp';

const FACILITATOR_URL = process.env.X402_FACILITATOR_URL || 'https://x402.org/facilitator';
const PRICE_STROOPS = '1000000'; // 0.1 XLM in base units (7 decimals)

const { MERCHANT_PUBLIC, AGENT_SECRET } = process.env;
if (!MERCHANT_PUBLIC || !AGENT_SECRET) throw new Error('MERCHANT_PUBLIC and AGENT_SECRET must be set in .env');

// ---- Server: merchant's paid endpoint ----
const facilitator = new HTTPFacilitatorClient({ url: FACILITATOR_URL });
const resourceServer = new x402ResourceServer(facilitator).register(STELLAR_TESTNET_CAIP2, new ServerScheme());
await resourceServer.initialize();
const requirements = await resourceServer.buildPaymentRequirements({
  scheme: 'exact',
  payTo: MERCHANT_PUBLIC,
  price: { asset: XLM_SAC_TESTNET, amount: PRICE_STROOPS },
  network: STELLAR_TESTNET_CAIP2,
});
console.log('payment requirements:', JSON.stringify(requirements));

let lastSettle = null;
const server = http.createServer(async (req, res) => {
  try {
    const url = `http://127.0.0.1:${server.address().port}${req.url}`;
    const sigHeader = req.headers['payment-signature'];
    if (!sigHeader) {
      const paymentRequired = await resourceServer.createPaymentRequiredResponse(requirements, { url, description: 'OrbitScope spike: x402 paid endpoint' });
      res.setHeader('PAYMENT-REQUIRED', encodePaymentRequiredHeader(paymentRequired));
      res.statusCode = 402;
      return res.end(JSON.stringify({ error: 'payment required' }));
    }
    const payload = decodePaymentSignatureHeader(sigHeader);
    const matched = resourceServer.findMatchingRequirements(requirements, payload);
    if (!matched) {
      res.statusCode = 402;
      return res.end(JSON.stringify({ error: 'no matching requirements' }));
    }
    const verify = await resourceServer.verifyPayment(payload, matched);
    console.log('  server: verify ->', JSON.stringify(verify));
    if (!verify.isValid) {
      res.statusCode = 402;
      return res.end(JSON.stringify({ error: 'verify failed', verify }));
    }
    const settle = await resourceServer.settlePayment(payload, matched);
    console.log('  server: settle ->', JSON.stringify(settle));
    lastSettle = settle;
    res.setHeader('PAYMENT-RESPONSE', encodePaymentResponseHeader(settle));
    res.statusCode = settle.success ? 200 : 402;
    res.end(JSON.stringify({ message: settle.success ? 'payment settled' : 'settle failed' }));
  } catch (e) {
    console.error('server error:', e.message);
    res.statusCode = 500;
    res.end('server error');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

// ---- Client: agent pays ----
const signer = createEd25519Signer(AGENT_SECRET, STELLAR_TESTNET_CAIP2);
// Spend controls stay on: only default assets plus the XLM SAC on testnet, capped at the price.
const client = x402Client.fromConfig({
  schemes: [{ network: STELLAR_TESTNET_CAIP2, client: new ClientScheme(signer) }],
  spendControls: {
    allowedAssets: [{ network: STELLAR_TESTNET_CAIP2, asset: XLM_SAC_TESTNET, maxAmountPerPayment: PRICE_STROOPS }],
  },
});
const payFetch = wrapFetchWithPayment(fetch, client);

console.log(`x402 exact | facilitator ${FACILITATOR_URL} | merchant ${MERCHANT_PUBLIC} | agent ${signer.address} | token ${XLM_SAC_TESTNET}`);
try {
  const response = await payFetch(`http://127.0.0.1:${server.address().port}/paid`);
  console.log('HTTP status:', response.status);
  console.log('body:', await response.text());
  const header = response.headers.get('PAYMENT-RESPONSE');
  const paymentResponse = header ? decodePaymentResponseHeader(header) : lastSettle;
  console.log('payment response:', JSON.stringify(paymentResponse));
  if (paymentResponse?.transaction) {
    console.log('Transaction hash:', paymentResponse.transaction);
    console.log(`Explorer: https://stellar.expert/explorer/testnet/tx/${paymentResponse.transaction}`);
  }
  mkdirSync('docs/spike-raw', { recursive: true });
  writeFileSync('docs/spike-raw/x402.run.json', JSON.stringify({ facilitator: FACILITATOR_URL, requirements, paymentResponse }, null, 2) + '\n', 'utf8');
  console.log('saved docs/spike-raw/x402.run.json');
} finally {
  server.close();
}
