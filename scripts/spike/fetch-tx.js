// Spike B4: fetch a TESTNET transaction from the Soroban RPC, save the raw response and a decoded analysis.
// Usage: node scripts/spike/fetch-tx.js <txHash> <label>      (fetch from RPC, then decode)
//        node scripts/spike/fetch-tx.js --redecode <label>      (re-decode an existing docs/spike-raw/<label>.rpc.json)
// Writes docs/spike-raw/<label>.rpc.json (raw RPC result) and docs/spike-raw/<label>.analysis.json.
// Decoding lives in src/decode.js so the ingester and classifier use exactly the same code.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { decodeTransaction } from '../../src/decode.js';
import { getTransactionRaw } from '../../src/rpc.js';

const args = process.argv.slice(2);
let hash;
let label;
let result;
if (args[0] === '--redecode') {
  label = args[1];
  if (!/^[a-z0-9-]+$/.test(label || '')) throw new Error('usage: fetch-tx.js --redecode <label>');
  result = JSON.parse(readFileSync(`docs/spike-raw/${label}.rpc.json`, 'utf8'));
  hash = JSON.parse(readFileSync(`docs/spike-raw/${label}.analysis.json`, 'utf8')).hash;
} else {
  [hash, label] = args;
  if (!/^[0-9a-f]{64}$/.test(hash || '') || !/^[a-z0-9-]+$/.test(label || '')) {
    console.error('usage: node scripts/spike/fetch-tx.js <64-hex-hash> <label>');
    process.exit(1);
  }
  result = await getTransactionRaw(hash);
  mkdirSync('docs/spike-raw', { recursive: true });
  writeFileSync(`docs/spike-raw/${label}.rpc.json`, JSON.stringify(result, null, 2) + '\n', 'utf8');
}

if (result.status !== 'SUCCESS') {
  console.log(`status ${result.status} for ${hash}`);
  process.exit(result.status === 'NOT_FOUND' ? 2 : 0);
}

const analysis = decodeTransaction(result, hash);
writeFileSync(`docs/spike-raw/${label}.analysis.json`, JSON.stringify(analysis, null, 2) + '\n', 'utf8');
console.log(JSON.stringify(analysis, null, 2));
