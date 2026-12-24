// Spike B4: fetch a TESTNET transaction from the Soroban RPC, save the raw response and a decoded analysis.
// Usage: node scripts/spike/fetch-tx.js <txHash> <label>
// Writes docs/spike-raw/<label>.rpc.json (raw RPC result) and docs/spike-raw/<label>.analysis.json.
//
// Decoding uses stellar-sdk 17.4.0 (npm alias "stellar-sdk-v17") because 15.1.0, which @stellar/mpp requires,
// cannot decode Protocol 30 XDR such as the "address_v2" Soroban credentials used by the x402 facilitator.
// SDK 17 decodes XDR into plain objects keyed by the snake_case XDR arm name, which is what this file reads.
import { mkdirSync, writeFileSync } from 'node:fs';
import { xdr, TransactionBuilder, Networks } from 'stellar-sdk-v17';
import { STELLAR_TESTNET, SOROBAN_RPC_URLS } from '@stellar/mpp';

const [hash, label] = process.argv.slice(2);
if (!/^[0-9a-f]{64}$/.test(hash || '') || !/^[a-z0-9-]+$/.test(label || '')) {
  console.error('usage: node scripts/spike/fetch-tx.js <64-hex-hash> <label>');
  process.exit(1);
}
const RPC = SOROBAN_RPC_URLS[STELLAR_TESTNET];

const hex = (v) => Buffer.from(v).toString('hex');
// SDK 17 XDR objects expose the readable snake_case form via toJSON(); normalise through it.
const toJ = (o) => JSON.parse(JSON.stringify(o, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
const isBytes = (v) => v instanceof Uint8Array || Buffer.isBuffer(v);

// Convert a decoded ScVal ({ address: ... } / { i128: ... } / { map: [...] } ...) into plain JSON.
function scv(v) {
  if (v === null || v === undefined) return v;
  if (typeof v !== 'object' || isBytes(v)) return isBytes(v) ? hex(v) : typeof v === 'bigint' ? v.toString() : v;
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
      return typeof x === 'bigint' || typeof x === 'number' ? x.toString() : plain(x);
  }
}

function plain(v) {
  if (typeof v === 'bigint') return v.toString();
  if (isBytes(v)) return hex(v);
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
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

async function rpcCall(method, params) {
  const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await res.json();
  if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error)}`);
  return j.result;
}

const result = await rpcCall('getTransaction', { hash });
mkdirSync('docs/spike-raw', { recursive: true });
writeFileSync(`docs/spike-raw/${label}.rpc.json`, JSON.stringify(result, null, 2) + '\n', 'utf8');
if (result.status !== 'SUCCESS') {
  console.log(`status ${result.status} for ${hash}`);
  process.exit(result.status === 'NOT_FOUND' ? 2 : 0);
}

const tx = TransactionBuilder.fromXDR(result.envelopeXdr, Networks.TESTNET);
const isFeeBump = !!tx.innerTransaction;
const inner = isFeeBump ? tx.innerTransaction : tx;

const analysis = {
  hash,
  explorer: `https://stellar.expert/explorer/testnet/tx/${hash}`,
  status: result.status,
  ledger: result.ledger,
  createdAt: result.createdAt,
  feeBump: isFeeBump,
  feeSourceAccount: isFeeBump ? tx.feeSource : null,
  outerFeeStroops: tx.fee,
  sourceAccount: inner.source,
  innerHash: isFeeBump ? hex(inner.hash()) : null,
  memo: inner.memo && inner.memo.type !== 'none' ? plain(inner.memo.value) : null,
  operations: inner.operations.map(decodeOp),
  events: (result.events?.contractEventsXdr || []).flat().map(decodeEvent),
  eventsSource: 'rpc getTransaction events.contractEventsXdr',
};

writeFileSync(`docs/spike-raw/${label}.analysis.json`, JSON.stringify(plain(analysis), null, 2) + '\n', 'utf8');
console.log(JSON.stringify(plain(analysis), null, 2));
