// A merchant server that reports a receipt to OrbitScope after every paid request. Stellar testnet only.
// Env: ORBITSCOPE_API_URL (e.g. http://127.0.0.1:3000), MERCHANT_PUBLIC (the G... account you are paid at),
//      RECEIPT_TOKEN (only if the OrbitScope API was started with RECEIPT_TOKEN set).
import express from 'express';
import { XLM_SAC_TESTNET } from '@stellar/mpp';
import { createReporter, reportOnSuccess } from '../src/middleware/report.js';

const PRICE = '1000000'; // base units as a string: 1000000 = 0.1 XLM (7 decimals)

export function createMerchantApp({ paymentMiddleware, env = process.env }) {
  const report = createReporter({
    apiUrl: env.ORBITSCOPE_API_URL,
    merchant: env.MERCHANT_PUBLIC,
    asset: { chain: 'stellar', network: 'testnet', assetId: XLM_SAC_TESTNET },
    token: env.RECEIPT_TOKEN,
  });
  const app = express();
  app.get('/weather',
    // 1. After a 2xx response, post the receipt. Returning a falsy value skips reporting.
    reportOnSuccess(report, (req, res) => res.locals.settle?.success && {
      protocol: 'x402', // or 'mpp-charge'
      amount: PRICE,
      reference: res.locals.settle.transaction, // the settlement transaction hash, 64 lowercase hex characters
      resource: req.path,
      payer: res.locals.settle.payer, // optional
    }),
    // 2. Your payment code: verify and settle, then leave the result in res.locals.settle.
    paymentMiddleware,
    // 3. The paid resource.
    (_req, res) => res.json({ forecast: 'sunny' }));
  return app;
}
