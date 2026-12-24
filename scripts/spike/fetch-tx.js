// Spike B4: fetch a TESTNET transaction from the Soroban RPC, save the raw response and a decoded analysis.
// Usage: node scripts/spike/fetch-tx.js <txHash> <label>
// Writes docs/spike-raw/<label>.rpc.json (raw RPC result) and docs/spike-raw/<label>.analysis.json.
import { mkdirSync, writeFileSync } from 'node:fs';
import { xdr, TransactionBuilder, Networks, Address, scValToNative } from '@stellar/stellar-sdk';
import { STELLAR_TESTNET, SOROBAN_RPC_URLS } from '@stellar/mpp';

const [hash, label] = process.argv.slice(2);
if (!/^[0-9a-f]{64}$/.test(hash || '') || !label) {
  console.error('usage: node scripts/spike/fetch-tx.js <64-hex-hash> <label>');
  process.exit(1);
}
const RPC = SOROBAN_RPC_URLS[STELLAR_TESTNET];

function plain(v) {
  if (typeof v === 'bigint') return v.toString();
  if (v && v.type === 'Buffer' && Array.isArray(v.data)) return Buffer.from(v.data).toString('hex');
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return Buffer.from(v).toString('hex');
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}
const native = (sc) => { try { return plain(scValToNative(sc)); } catch { return `<undecodable ${sc.switch().name}>`; } };

function decodeEvent(ev) {
  const body = ev.body().v0();
  return {
    type: ev.type().name,
    contractId: ev.contractId() ? Address.fromScAddress(xdr.ScAddress.scAddressTypeContract(ev.contractId())).toString() : null,
    topics: body.topics().map(native),
    data: native(body.data()),
  };
}

async function rpc(method, params) {
  const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await res.json();
  if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error)}`);
  return j.result;
}

function decodeInvoke(op) {
  const out = { type: op.type, source: op.source || null };
  if (op.type !== 'invokeHostFunction') return out;
  const fn = op.func;
  out.hostFunction = fn.switch().name;
  if (fn.switch().name === 'hostFunctionTypeInvokeContract') {
    const ic = fn.invokeContract();
    out.contract = Address.fromScAddress(ic.contractAddress()).toString();
    out.function = ic.functionName().toString();
    out.args = ic.args().map(native);
  } else if (fn.switch().name === 'hostFunctionTypeCreateContract' || fn.switch().name === 'hostFunctionTypeCreateContractV2') {
    out.createContract = true;
    const cc = fn.switch().name === 'hostFunctionTypeCreateContractV2' ? fn.createContractV2() : fn.createContract();
    const exe = cc.executable();
    out.executable = exe.switch().name;
    if (exe.switch().name === 'contractExecutableWasm') out.wasmHash = Buffer.from(exe.wasmHash()).toString('hex');
    const pre = cc.contractIdPreimage();
    if (pre.switch().name === 'contractIdPreimageFromAddress') {
      out.deployer = Address.fromScAddress(pre.fromAddress().address()).toString();
    }
    if (fn.switch().name === 'hostFunctionTypeCreateContractV2') out.constructorArgs = cc.constructorArgs().map(native);
  }
  out.auth = (op.auth || []).map((a) => {
    const c = a.credentials();
    const t = c.switch().name;
    return { credentials: t, address: t === 'sorobanCredentialsAddress' ? Address.fromScAddress(c.address().address()).toString() : null };
  });
  return out;
}

const result = await rpc('getTransaction', { hash });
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
  outerFee: tx.fee,
  sourceAccount: inner.source,
  innerHash: isFeeBump ? Buffer.from(inner.hash()).toString('hex') : null,
  memo: inner.memo && inner.memo.type !== 'none' ? plain(inner.memo.value) : null,
  operations: inner.operations.map(decodeInvoke),
  events: [],
  eventsSource: null,
};

// Contract events: prefer the RPC "events" field if the node returned it, else decode from the result meta XDR.
try {
  if (result.events && result.events.contractEventsXdr) {
    analysis.eventsSource = 'rpc.events.contractEventsXdr';
    analysis.events = result.events.contractEventsXdr.flat().map((b) => decodeEvent(xdr.ContractEvent.fromXDR(b, 'base64')));
  } else {
    const meta = xdr.TransactionMeta.fromXDR(result.resultMetaXdr, 'base64');
    const v = meta.switch();
    analysis.metaVersion = v;
    let evs = [];
    if (v === 3) {
      const sm = meta.v3().sorobanMeta();
      evs = sm ? sm.events() : [];
      analysis.eventsSource = 'resultMetaXdr.v3.sorobanMeta.events';
    } else if (v === 4) {
      evs = meta.v4().operations().flatMap((o) => o.events());
      analysis.eventsSource = 'resultMetaXdr.v4.operations[].events';
    }
    analysis.events = evs.map(decodeEvent);
  }
} catch (e) {
  analysis.eventsError = e.message;
}

writeFileSync(`docs/spike-raw/${label}.analysis.json`, JSON.stringify(plain(analysis), null, 2) + '\n', 'utf8');
console.log(JSON.stringify(plain(analysis), null, 2));
