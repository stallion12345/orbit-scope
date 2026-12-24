// Extend the TTL of the already-uploaded one-way-channel contract code on Stellar TESTNET, so the session demo
// can deploy channels from it. Follows the Stellar docs guide "Extend a deployed contract's TTL with code":
// https://developers.stellar.org/docs/build/guides/archival/extending-wasm-ttl
// (contract-code ledger key in the read-only footprint + Operation.extendFootprintTtl + prepareTransaction).
//
// extendTo is a floor: the entry will live for at least extendTo ledgers from now. If it already lives longer,
// the network leaves it alone, so re-running is harmless.
//
// Usage: node --env-file=.env scripts/ensure-wasm-ttl.js [wasmHashHex] [extendToLedgers]
// The fee is paid by the agent account. Secrets are never printed.
import { Keypair, Networks, Operation, SorobanDataBuilder, TransactionBuilder, xdr, rpc } from '@stellar/stellar-sdk';
import { STELLAR_TESTNET, SOROBAN_RPC_URLS } from '@stellar/mpp';
import { DEFAULT_CHANNEL_WASM_HASH } from '../src/config.js';

const wasmHash = process.argv[2] || DEFAULT_CHANNEL_WASM_HASH;
// 500,000 ledgers (~29 days at ~5 s/ledger) as in the docs example; the CLI cookbook cites 535,679 as its maximum.
const extendTo = Number(process.argv[3] || 500000);
const MAX_FEE_STROOPS = 100000; // inclusion-fee cap from the docs example (0.01 XLM)

if (!/^[0-9a-f]{64}$/.test(wasmHash)) throw new Error('wasm hash must be 64 lowercase hex characters');
if (!Number.isInteger(extendTo) || extendTo <= 0 || extendTo > 535679) throw new Error('extendTo must be an integer from 1 to 535679');
if (!process.env.AGENT_SECRET) throw new Error('AGENT_SECRET must be set in .env');

const server = new rpc.Server(SOROBAN_RPC_URLS[STELLAR_TESTNET]);
const source = Keypair.fromSecret(process.env.AGENT_SECRET);
const codeKey = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmHash, 'hex') }));

async function liveUntil() {
  const res = await server.getLedgerEntries(codeKey);
  if (!res.entries.length) throw new Error(`contract code ${wasmHash} not found on testnet (archived or never uploaded)`);
  return { liveUntil: res.entries[0].liveUntilLedgerSeq, latest: res.latestLedger };
}

const before = await liveUntil();
console.log(`wasm ${wasmHash}`);
console.log(`before: liveUntilLedgerSeq=${before.liveUntil} latestLedger=${before.latest} (${before.liveUntil - before.latest} ledgers left)`);

if (before.liveUntil - before.latest >= extendTo) {
  console.log(`already lives at least ${extendTo} ledgers; nothing to do`);
  process.exit(0);
}

const { sorobanInclusionFee } = await server.getFeeStats();
const fee = String(Math.min(Number(sorobanInclusionFee.p90), MAX_FEE_STROOPS));
const account = await server.getAccount(source.publicKey());
const tx = new TransactionBuilder(account, { fee, networkPassphrase: Networks.TESTNET })
  .setSorobanData(new SorobanDataBuilder().setReadOnly([codeKey]).build())
  .addOperation(Operation.extendFootprintTtl({ extendTo }))
  .setTimeout(60)
  .build();

const prepared = await server.prepareTransaction(tx);
prepared.sign(source);
const sent = await server.sendTransaction(prepared);
if (sent.status === 'ERROR') throw new Error(`sendTransaction failed: ${sent.errorResult?.toXDR('base64')}`);

let final;
for (let i = 0; i < 40; i++) {
  final = await server.getTransaction(sent.hash);
  if (final.status !== 'NOT_FOUND') break;
  await new Promise((r) => setTimeout(r, 1000));
}
if (final?.status !== 'SUCCESS') throw new Error(`extend tx ${sent.hash} ended with status ${final?.status}`);

const after = await liveUntil();
console.log(`extend tx: ${sent.hash} (ledger ${final.ledger})`);
console.log(`explorer: https://stellar.expert/explorer/testnet/tx/${sent.hash}`);
console.log(`after:  liveUntilLedgerSeq=${after.liveUntil} latestLedger=${after.latest} (${after.liveUntil - after.latest} ledgers left)`);
console.log(`NEW EXPIRY LEDGER: ${after.liveUntil}`);
