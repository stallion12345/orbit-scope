// Demo merchant server (Express) for the synthetic traffic generator. Stellar TESTNET, native XLM via its SAC.
//   GET /charge          MPP charge, 0.1 XLM
//   GET /charge-misreport MPP charge, 0.1 XLM, but the receipt deliberately reports a wrong amount (fault injection)
//   GET /session         MPP session (one-way channel) request, 0.1 XLM per request
//   GET /x402            x402 exact, 0.1 XLM, settled by the public x402.org facilitator
// After every successful paid response the reporting middleware posts a receipt to OrbitScope.
import express from 'express';
import { randomBytes } from 'node:crypto';
import { Receipt } from 'mppx';
import { Mppx as ChargeMppx, Store as ChargeStore, stellar as chargeStellar } from '@stellar/mpp/charge/server';
import { Mppx as ChannelMppx, Store as ChannelStore, stellar as channelStellar } from '@stellar/mpp/channel/server';
import { XLM_SAC_TESTNET, STELLAR_TESTNET, SOROBAN_RPC_URLS } from '@stellar/mpp';
import { x402ResourceServer, HTTPFacilitatorClient } from '@x402/core/server';
import { encodePaymentRequiredHeader, decodePaymentSignatureHeader, encodePaymentResponseHeader } from '@x402/core/http';
import { STELLAR_TESTNET_CAIP2 } from '@x402/stellar';
import { ExactStellarScheme } from '@x402/stellar/exact/server';
import { createReporter, reportOnSuccess } from '../middleware/report.js';

export const PRICE_XLM = '0.1';
export const PRICE_BASE_UNITS = '1000000';
export const X402_FACILITATOR_URL = 'https://x402.org/facilitator';
const ASSET = Object.freeze({ chain: 'stellar', network: 'testnet', assetId: XLM_SAC_TESTNET });

const toWebRequest = (req, port) => new Request(`http://127.0.0.1:${port}${req.originalUrl}`, { method: req.method, headers: new Headers(req.headers) });
async function sendWeb(res, webRes) {
  webRes.headers.forEach((v, k) => res.setHeader(k, v));
  res.status(webRes.status).send(await webRes.text());
}
const mppReceipt = (res) => {
  const h = res.getHeader('payment-receipt');
  return h ? Receipt.deserialize(String(h)) : null;
};

/**
 * @param {{ merchant: string, channelId?: string, commitmentPublicKey?: string, apiUrl: string, origin?: string, log?: Function }} opts
 */
export async function startMerchant({ merchant, channelId, commitmentPublicKey, apiUrl, origin = 'synthetic', log = console.log }) {
  const rpcUrl = SOROBAN_RPC_URLS[STELLAR_TESTNET];
  const baseReport = createReporter({ apiUrl, merchant, asset: ASSET, origin, log });
  const pending = new Set();
  const reported = [];
  const report = (args) => {
    const p = baseReport(args).then((r) => {
      reported.push(r);
      return r;
    });
    pending.add(p);
    p.finally(() => pending.delete(p));
    return p;
  };
  const flushReports = () => Promise.all([...pending]);
  const app = express();
  let port;

  const charge = ChargeMppx.create({
    secretKey: randomBytes(32).toString('hex'), // per-run challenge HMAC secret, not a Stellar key
    methods: [chargeStellar.charge({ recipient: merchant, currency: XLM_SAC_TESTNET, network: STELLAR_TESTNET, rpcUrl, store: ChargeStore.memory() })],
  });
  const chargeHandler = async (req, res) => sendWeb(res, await (async () => {
    const r = await charge.charge({ amount: PRICE_XLM, description: `OrbitScope demo ${req.path}` })(toWebRequest(req, port));
    return r.status === 402 ? r.challenge : r.withReceipt(Response.json({ ok: true, path: req.path }));
  })());
  const chargeReport = (reportedAmount) => (req, res) => {
    const rc = mppReceipt(res);
    return rc && { protocol: 'mpp-charge', amount: reportedAmount, reference: rc.reference, resource: req.path };
  };
  app.get('/charge', reportOnSuccess(report, chargeReport(PRICE_BASE_UNITS)), chargeHandler);
  // FAULT INJECTION: the merchant reports 1 base unit more than it charged.
  app.get('/charge-misreport', reportOnSuccess(report, chargeReport((BigInt(PRICE_BASE_UNITS) + 1n).toString())), chargeHandler);

  if (channelId) {
    const channel = ChannelMppx.create({
      secretKey: randomBytes(32).toString('hex'),
      methods: [channelStellar.channel({ channel: channelId, commitmentKey: commitmentPublicKey, network: STELLAR_TESTNET, rpcUrl, sourceAccount: merchant, store: ChannelStore.memory(), checkOnChainState: false })],
    });
    app.get('/session', reportOnSuccess(report, (req, res) => {
      const rc = mppReceipt(res);
      return rc && { protocol: 'mpp-session', amount: PRICE_BASE_UNITS, reference: channelId, resource: req.path, receiptId: `mpp-session:${channelId}:${rc.reference}` };
    }), async (req, res) => {
      const r = await channel.channel({ amount: PRICE_XLM, description: 'OrbitScope demo session request' })(toWebRequest(req, port));
      await sendWeb(res, r.status === 402 ? r.challenge : r.withReceipt(Response.json({ ok: true, path: req.path })));
    });
  }

  const x402 = new x402ResourceServer(new HTTPFacilitatorClient({ url: X402_FACILITATOR_URL })).register(STELLAR_TESTNET_CAIP2, new ExactStellarScheme());
  await x402.initialize();
  const requirements = await x402.buildPaymentRequirements({ scheme: 'exact', payTo: merchant, price: { asset: XLM_SAC_TESTNET, amount: PRICE_BASE_UNITS }, network: STELLAR_TESTNET_CAIP2 });
  app.get('/x402', reportOnSuccess(report, (req, res) => res.locals.settle?.success && {
    protocol: 'x402', amount: PRICE_BASE_UNITS, reference: res.locals.settle.transaction, resource: req.path, payer: res.locals.settle.payer,
  }), async (req, res) => {
    const sig = req.get('payment-signature');
    if (!sig) {
      const pr = await x402.createPaymentRequiredResponse(requirements, { url: `http://127.0.0.1:${port}${req.path}`, description: 'OrbitScope demo x402' });
      res.setHeader('PAYMENT-REQUIRED', encodePaymentRequiredHeader(pr));
      return res.status(402).json({ error: 'payment required' });
    }
    const payload = decodePaymentSignatureHeader(sig);
    const matched = x402.findMatchingRequirements(requirements, payload);
    if (!matched) return res.status(402).json({ error: 'no matching requirements' });
    const verify = await x402.verifyPayment(payload, matched);
    if (!verify.isValid) return res.status(402).json({ error: 'verify failed' });
    const settle = await x402.settlePayment(payload, matched);
    res.locals.settle = settle;
    res.setHeader('PAYMENT-RESPONSE', encodePaymentResponseHeader(settle));
    res.status(settle.success ? 200 : 402).json({ ok: settle.success, transaction: settle.transaction });
  });

  app.use((err, _req, res, _next) => {
    log(`merchant error: ${err.message}`);
    res.status(500).json({ error: 'merchant error' });
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  port = server.address().port;
  return { url: `http://127.0.0.1:${port}`, server, report, flushReports, reported, asset: ASSET };
}
