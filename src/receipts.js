// Merchant-reported receipts: strict validation. A receipt is the merchant's claim that it was paid;
// the reconciler (src/reconcile.js) checks the claim against the ledger.
//
// Fields (all required unless marked optional; no other fields are accepted):
//   receiptId   string, 1-128 chars [A-Za-z0-9._:-]; the idempotency key
//   protocol    'mpp-charge' | 'mpp-session' | 'x402'
//   merchant    Stellar account (G...) that was paid
//   payer       optional Stellar account (G...) of the payer
//   asset       { chain, network, assetId } registered in src/assets.js
//   amount      integer base units as a decimal string, > 0, no leading zeros
//   reference   mpp-charge / x402: the 64-hex transaction hash
//               mpp-session: the channel contract ID (C...) - the session identifier OrbitScope reconciles on
//   resource    the paid resource path, starting with "/" (max 512 chars)
//   reportedAt  ISO-8601 UTC timestamp, e.g. 2026-12-24T10:37:38.727Z
//   origin      optional 'live' | 'synthetic' (default 'live'); 'recorded' is reserved for npm run seed:fixtures
import { StrKey } from '@stellar/stellar-sdk';
import { assetRegistry } from './assets.js';

export const PROTOCOLS = Object.freeze(['mpp-charge', 'mpp-session', 'x402']);
const ALLOWED = new Set(['receiptId', 'protocol', 'merchant', 'payer', 'asset', 'amount', 'reference', 'resource', 'reportedAt', 'origin']);
const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const AMOUNT = /^[1-9][0-9]{0,38}$/;
const TX_HASH = /^[0-9a-f]{64}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

export class ReceiptValidationError extends Error {
  constructor(errors) {
    super(`invalid receipt: ${errors.join('; ')}`);
    this.name = 'ReceiptValidationError';
    this.errors = errors;
  }
}

/**
 * Validate an untrusted receipt body. Returns { receipt, origin } with a normalised receipt object
 * (fixed key order, so identical receipts serialise identically). Throws ReceiptValidationError.
 */
export function validateReceipt(body, { now = Date.now(), allowRecorded = false } = {}) {
  const errors = [];
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ReceiptValidationError(['body must be a JSON object']);
  for (const k of Object.keys(body)) if (!ALLOWED.has(k)) errors.push(`unknown field "${k}"`);

  const str = (k) => typeof body[k] === 'string';
  if (!str('receiptId') || !ID.test(body.receiptId)) errors.push('receiptId must be 1-128 characters of [A-Za-z0-9._:-]');
  if (!PROTOCOLS.includes(body.protocol)) errors.push(`protocol must be one of ${PROTOCOLS.join(', ')}`);
  if (!str('merchant') || !StrKey.isValidEd25519PublicKey(body.merchant)) errors.push('merchant must be a valid Stellar account (G...)');
  if (body.payer !== undefined && (!str('payer') || !StrKey.isValidEd25519PublicKey(body.payer))) errors.push('payer, when given, must be a valid Stellar account (G...)');
  if (!str('amount') || !AMOUNT.test(body.amount)) errors.push('amount must be a positive integer in base units, as a string without leading zeros');

  let asset = null;
  const a = body.asset;
  if (!a || typeof a !== 'object' || Array.isArray(a) || Object.keys(a).some((k) => !['chain', 'network', 'assetId'].includes(k))) {
    errors.push('asset must be an object { chain, network, assetId }');
  } else {
    try {
      const entry = assetRegistry.lookup({ chain: a.chain, network: a.network, assetId: a.assetId });
      asset = { chain: entry.chain, network: entry.network, assetId: entry.assetId };
    } catch (e) {
      errors.push(`asset is not registered: ${e.message}`);
    }
  }

  if (!str('reference')) errors.push('reference must be a string');
  else if (body.protocol === 'mpp-session') {
    if (!StrKey.isValidContract(body.reference)) errors.push('reference for mpp-session must be the channel contract ID (C...)');
  } else if (!TX_HASH.test(body.reference)) errors.push('reference must be a 64-character lowercase hex transaction hash');

  if (!str('resource') || !body.resource.startsWith('/') || body.resource.length > 512 || /[\u0000-\u001f]/.test(body.resource)) {
    errors.push('resource must be a path starting with "/" (max 512 chars, no control characters)');
  }
  if (!str('reportedAt') || !ISO.test(body.reportedAt) || Number.isNaN(Date.parse(body.reportedAt))) {
    errors.push('reportedAt must be an ISO-8601 UTC timestamp like 2026-12-24T10:37:38.727Z');
  } else if (Date.parse(body.reportedAt) > now + MAX_CLOCK_SKEW_MS) {
    errors.push('reportedAt is in the future');
  }

  const origin = body.origin ?? 'live';
  const origins = allowRecorded ? ['live', 'synthetic', 'recorded'] : ['live', 'synthetic'];
  if (!origins.includes(origin)) errors.push(`origin must be one of ${origins.join(', ')}`);

  if (errors.length) throw new ReceiptValidationError(errors);
  const receipt = {
    receiptId: body.receiptId,
    protocol: body.protocol,
    merchant: body.merchant,
    ...(body.payer !== undefined ? { payer: body.payer } : {}),
    asset,
    amount: body.amount,
    reference: body.reference,
    resource: body.resource,
    reportedAt: body.reportedAt,
  };
  return { receipt, origin };
}
