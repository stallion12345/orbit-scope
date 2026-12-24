// Spike B2 helper: download an already-uploaded contract wasm from TESTNET by hash,
// verify sha256(wasm) == hash, and print the contract spec (function names, argument names and types).
// Usage: node scripts/spike/inspect-wasm.js <wasmHashHex>
import { createHash } from 'node:crypto';
import { xdr, contract } from '@stellar/stellar-sdk';
import { STELLAR_TESTNET, SOROBAN_RPC_URLS } from '@stellar/mpp';

const hash = process.argv[2];
if (!/^[0-9a-f]{64}$/.test(hash || '')) throw new Error('usage: inspect-wasm.js <64-hex wasm hash>');
const RPC = SOROBAN_RPC_URLS[STELLAR_TESTNET];

const key = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(hash, 'hex') })).toXDR('base64');
const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLedgerEntries', params: { keys: [key] } }) });
const j = (await res.json()).result;
if (!j.entries?.length) throw new Error('wasm hash not found on testnet');
const entry = xdr.LedgerEntryData.fromXDR(j.entries[0].xdr, 'base64').contractCode();
const wasm = Buffer.from(entry.code());
const actual = createHash('sha256').update(wasm).digest('hex');
console.log('wasm bytes:', wasm.length, '| sha256 matches requested hash:', actual === hash, '| liveUntilLedgerSeq:', j.entries[0].liveUntilLedgerSeq, '| latestLedger:', j.latestLedger);

const typeName = (t) => {
  const n = t.switch().name;
  if (n === 'scSpecTypeBytesN') return `BytesN<${t.bytesN().n()}>`;
  if (n === 'scSpecTypeOption') return `Option<${typeName(t.option().valueType())}>`;
  if (n === 'scSpecTypeUdt') return `UDT:${t.udt().name().toString()}`;
  return n.replace('scSpecType', '');
};

const spec = contract.Spec.fromWasm(wasm);
for (const e of spec.entries) {
  const k = e.switch().name;
  if (k === 'scSpecEntryFunctionV0') {
    const f = e.functionV0();
    console.log(`fn ${f.name().toString()}(${f.inputs().map((i) => `${i.name().toString()}: ${typeName(i.type())}`).join(', ')}) -> ${f.outputs().map(typeName).join(',') || '()'}`);
  } else if (k === 'scSpecEntryEventV0') {
    const ev = e.eventV0();
    console.log(`event ${ev.name().toString()} topics=[${ev.prefixTopics().map((x) => x.toString()).join(',')}] params=[${ev.params().map((p) => `${p.name().toString()}:${typeName(p.type())}`).join(', ')}]`);
  } else {
    console.log(k);
  }
}
