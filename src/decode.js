// Decode a raw Stellar RPC transaction record (getTransaction result, or one item of getTransactions)
// into the plain "analysis" shape used by the classifier (see docs/spike-raw/*.analysis.json).
//
// Uses stellar-sdk 17.4.0 (npm alias "stellar-sdk-v17"): 15.1.0, which @stellar/mpp requires, cannot decode
// Protocol 30 XDR such as the "address_v2" Soroban credentials. SDK 17 decodes XDR into objects whose toJSON()
// form is keyed by snake_case XDR arm names, which is what this module reads.
import { xdr, TransactionBuilder, Networks } from 'stellar-sdk-v17';

export const DECODER_VERSION = 1;

const isBytes = (v) => v instanceof Uint8Array || Buffer.isBuffer(v);
const hex = (v) => Buffer.from(v).toString('hex');
const toJ = (o) => JSON.parse(JSON.stringify(o, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));

function plain(v) {
  if (typeof v === 'bigint') return v.toString();
  if (isBytes(v)) return hex(v);
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}

/** Convert a toJSON()-form ScVal ({ address }, { i128 }, { map: [...] }, ...) into plain JSON. Integers become strings. */
export function scv(v) {
  if (v === null || v === undefined) return v;
  if (typeof v !== 'object') return typeof v === 'number' ? String(v) : v;
  const keys = Object.keys(v);
  if (keys.length !== 1) return plain(v);
  const [k] = keys;
  const x = v[k];
  switch (k) {
    case 'map':
      return Object.fromEntries((x || []).map((e) => [String(scv(e.key)), scv(e.val)]));
    case 'vec':
      return (x || []).map(scv);
    case 'bytes':
      return typeof x === 'string' ? x : hex(x);
    case 'address':
    case 'symbol':
    case 'string':
      return String(x);
    case 'bool':
      return x;
    default:
      return typeof x === 'bigint' || typeof x === 'number' ? String(x) : plain(x);
  }
}

function decodeAuth(rawEntry) {
  const entry = toJ(rawEntry);
  if (typeof entry.credentials === 'string') return { credentials: entry.credentials, address: null, signatureExpirationLedger: null };
  const [type] = Object.keys(entry.credentials);
  const c = entry.credentials[type];
  return {
    credentials: type,
    address: c && typeof c === 'object' && 'address' in c ? String(c.address) : null,
    signatureExpirationLedger: c?.signature_expiration_ledger ?? null,
  };
}

function decodeOp(op) {
  const out = { type: op.type, source: op.source || null };
  if (op.type !== 'invokeHostFunction') return out;
  const func = toJ(op.func);
  const [fnType] = Object.keys(func);
  const fn = func[fnType];
  out.hostFunction = fnType;
  if (fnType === 'invoke_contract') {
    out.contract = String(fn.contract_address);
    out.function = String(fn.function_name);
    out.args = (fn.args || []).map(scv);
  } else if (fnType === 'create_contract' || fnType === 'create_contract_v2') {
    out.createContract = true;
    out.executable = plain(fn.executable);
    out.contractIdPreimage = plain(fn.contract_id_preimage);
    if (fn.constructor_args) out.constructorArgs = fn.constructor_args.map(scv);
  }
  out.auth = (op.auth || []).map(decodeAuth);
  return out;
}

function decodeEvent(b64) {
  const e = toJ(xdr.ContractEvent.fromXDR(b64, 'base64'));
  return { type: String(e.type), contractId: e.contract_id ? String(e.contract_id) : null, topics: e.body.v0.topics.map(scv), data: scv(e.body.v0.data) };
}

function decodeReturnValue(resultMetaXdr) {
  if (!resultMetaXdr) return null;
  try {
    const meta = toJ(xdr.TransactionMeta.fromXDR(resultMetaXdr, 'base64'));
    const [ver] = Object.keys(meta);
    const rv = meta[ver]?.soroban_meta?.return_value;
    return rv === undefined || rv === null ? null : scv(rv);
  } catch {
    return null;
  }
}

/** Source and fee source of an envelope, without decoding operations (cheap filter for getTransactions scans). */
export function decodeEnvelopeAccounts(envelopeXdr) {
  const tx = TransactionBuilder.fromXDR(envelopeXdr, Networks.TESTNET);
  const isFeeBump = !!tx.innerTransaction;
  return { feeBump: isFeeBump, sourceAccount: (isFeeBump ? tx.innerTransaction : tx).source, feeSourceAccount: isFeeBump ? tx.feeSource : null };
}

/** Decode one getEvents record (base64 topic[] and value) into plain JSON. */
export function decodeRpcEvent(ev) {
  return {
    id: ev.id,
    ledger: ev.ledger,
    txHash: ev.txHash,
    contractId: ev.contractId || null,
    type: ev.type,
    topics: (ev.topic || []).map((t) => scv(toJ(xdr.ScVal.fromXDR(t, 'base64')))),
    data: ev.value ? scv(toJ(xdr.ScVal.fromXDR(ev.value, 'base64'))) : null,
  };
}

/**
 * @param {object} raw RPC transaction record (must contain envelopeXdr, status, ledger)
 * @param {string} hash transaction hash (getTransaction results do not include it; getTransactions items do as txHash)
 */
export function decodeTransaction(raw, hash = raw?.txHash) {
  if (!raw || typeof raw !== 'object') throw new TypeError('raw RPC transaction must be an object');
  if (!/^[0-9a-f]{64}$/.test(hash || '')) throw new TypeError(`invalid transaction hash ${JSON.stringify(hash)}`);
  if (typeof raw.envelopeXdr !== 'string') throw new TypeError(`transaction ${hash} has no envelopeXdr (status ${raw.status})`);

  const tx = TransactionBuilder.fromXDR(raw.envelopeXdr, Networks.TESTNET);
  const isFeeBump = !!tx.innerTransaction;
  const inner = isFeeBump ? tx.innerTransaction : tx;

  return plain({
    hash,
    explorer: `https://stellar.expert/explorer/testnet/tx/${hash}`,
    status: raw.status,
    ledger: raw.ledger,
    createdAt: raw.createdAt === undefined ? null : String(raw.createdAt),
    feeBump: isFeeBump,
    feeSourceAccount: isFeeBump ? tx.feeSource : null,
    outerFeeStroops: tx.fee,
    sourceAccount: inner.source,
    innerHash: isFeeBump ? hex(inner.hash()) : null,
    memo: inner.memo && inner.memo.type !== 'none' ? plain(inner.memo.value) : null,
    operations: inner.operations.map(decodeOp),
    events: (raw.events?.contractEventsXdr || []).flat().map(decodeEvent),
    eventsSource: 'rpc events.contractEventsXdr',
    returnValue: decodeReturnValue(raw.resultMetaXdr),
    decoderVersion: DECODER_VERSION,
  });
}
