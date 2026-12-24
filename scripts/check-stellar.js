// Smoke test: Stellar TESTNET only.
// Loads (or creates) the merchant and agent accounts, sends 1 XLM from agent to merchant with a text memo,
// waits for confirmation and prints the transaction hash and explorer link.
// Secret keys are never printed.
import { existsSync, appendFileSync, writeFileSync } from 'node:fs';
import {
  Horizon,
  Keypair,
  Networks,
  Operation,
  Asset,
  Memo,
  BASE_FEE,
  TransactionBuilder,
} from '@stellar/stellar-sdk';

const HORIZON_URL = process.env.HORIZON_URL || 'https://horizon-testnet.stellar.org';
const FRIENDBOT_URL = process.env.FRIENDBOT_URL || 'https://friendbot.stellar.org';
const NETWORK_PASSPHRASE = Networks.TESTNET;
const ENV_FILE = '.env';

if (process.env.STELLAR_NETWORK && process.env.STELLAR_NETWORK !== 'testnet') {
  throw new Error('This project is testnet only. Set STELLAR_NETWORK=testnet.');
}

const server = new Horizon.Server(HORIZON_URL);

async function friendbotFund(publicKey) {
  const res = await fetch(`${FRIENDBOT_URL}/?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) {
    throw new Error(`Friendbot failed for ${publicKey}: HTTP ${res.status}`);
  }
}

// Clean clone: no keys yet, so create and fund throwaway testnet merchant and agent accounts.
async function bootstrapAccounts() {
  console.log('No merchant/agent secrets found. Creating and funding two new testnet accounts...');
  const merchant = Keypair.random();
  const agent = Keypair.random();
  await friendbotFund(merchant.publicKey());
  await friendbotFund(agent.publicKey());
  const lines = [
    'STELLAR_NETWORK=testnet',
    `HORIZON_URL=${HORIZON_URL}`,
    `FRIENDBOT_URL=${FRIENDBOT_URL}`,
    `MERCHANT_PUBLIC=${merchant.publicKey()}`,
    `MERCHANT_SECRET=${merchant.secret()}`,
    `AGENT_PUBLIC=${agent.publicKey()}`,
    `AGENT_SECRET=${agent.secret()}`,
    '',
  ].join('\n');
  if (existsSync(ENV_FILE)) {
    appendFileSync(ENV_FILE, `\n${lines}`, 'utf8');
  } else {
    writeFileSync(ENV_FILE, lines, 'utf8');
  }
  console.log(`Saved new testnet keys to local ${ENV_FILE} (git-ignored).`);
  return { merchant, agent };
}

async function loadAccounts() {
  const { MERCHANT_SECRET, AGENT_SECRET } = process.env;
  const placeholder = (v) => !v || v.startsWith('S_YOUR_');
  if (placeholder(MERCHANT_SECRET) || placeholder(AGENT_SECRET)) {
    return bootstrapAccounts();
  }
  return {
    merchant: Keypair.fromSecret(MERCHANT_SECRET),
    agent: Keypair.fromSecret(AGENT_SECRET),
  };
}

function xlmBalance(account) {
  const native = account.balances.find((b) => b.asset_type === 'native');
  return native ? native.balance : '0';
}

const { merchant, agent } = await loadAccounts();

console.log(`Network:  testnet (${HORIZON_URL})`);
console.log(`Merchant: ${merchant.publicKey()}`);
console.log(`Agent:    ${agent.publicKey()}`);

const merchantBefore = await server.loadAccount(merchant.publicKey());
const agentAccount = await server.loadAccount(agent.publicKey());
console.log(`Merchant balance before: ${xlmBalance(merchantBefore)} XLM`);
console.log(`Agent balance before:    ${xlmBalance(agentAccount)} XLM`);

const tx = new TransactionBuilder(agentAccount, {
  fee: BASE_FEE,
  networkPassphrase: NETWORK_PASSPHRASE,
})
  .addOperation(
    Operation.payment({
      destination: merchant.publicKey(),
      asset: Asset.native(),
      amount: '1', // 1 XLM, Stellar string amount with up to 7 decimals
    }),
  )
  .addMemo(Memo.text('stellar-hacks smoke test'))
  .setTimeout(60)
  .build();

tx.sign(agent);

// submitTransaction resolves once the transaction is included in a ledger.
const result = await server.submitTransaction(tx);

const merchantAfter = await server.loadAccount(merchant.publicKey());
console.log(`Merchant balance after:  ${xlmBalance(merchantAfter)} XLM`);
console.log(`Confirmed in ledger: ${result.ledger}`);
console.log(`Transaction hash: ${result.hash}`);
console.log(`Explorer: https://stellar.expert/explorer/testnet/tx/${result.hash}`);
