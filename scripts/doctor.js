// npm run doctor — environment checks with clear next steps. Never prints secret values.
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const results = [];
const add = (status, name, detail, next) => results.push({ status, name, detail, next });

// 1. Node version >= 22.13 (node:sqlite unflagged)
const [maj, min] = process.versions.node.split('.').map(Number);
if (maj > 22 || (maj === 22 && min >= 13)) add('ok', 'Node version', `v${process.versions.node}`);
else add('fail', 'Node version', `v${process.versions.node} (need >= 22.13)`, 'Install Node 22.13 or newer from https://nodejs.org');

// 2. node:sqlite
try {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const v = db.prepare('select sqlite_version() v').get().v;
  db.close();
  add('ok', 'node:sqlite', `available (SQLite ${v}; still marked experimental by Node)`);
} catch (e) {
  add('fail', 'node:sqlite', e.message, 'Upgrade Node to >= 22.13');
}

// 3. dependencies
add(existsSync('node_modules/@stellar/mpp') ? 'ok' : 'fail', 'dependencies', existsSync('node_modules/@stellar/mpp') ? 'installed' : 'node_modules missing', 'Run: npm install');

// 4. offline demo inputs
const fixtures = ['mpp-charge-pull', 'mpp-charge-push', 'mpp-session-open', 'mpp-session-close', 'x402'].every((l) => existsSync(`docs/spike-raw/${l}.rpc.json`));
add(fixtures && existsSync('config/facilitators.json') ? 'ok' : 'fail', 'offline demo data', fixtures ? 'docs/spike-raw fixtures and config/facilitators.json present' : 'fixtures missing', 'Restore docs/spike-raw/ and config/ from git');

// 5. .env for live mode (presence and key names only)
if (!existsSync('.env')) {
  add('warn', '.env (live mode only)', 'not found; the offline demo does not need it', 'For live mode: copy .env.example to .env and fill in testnet keys (see README "Live mode")');
} else {
  const names = new Set(readFileSync('.env', 'utf8').split(/\r?\n/).map((l) => l.split('=')[0].trim()).filter(Boolean));
  const need = ['MERCHANT_PUBLIC', 'MERCHANT_SECRET', 'AGENT_PUBLIC', 'AGENT_SECRET'];
  const missing = need.filter((n) => !names.has(n));
  const placeholders = need.filter((n) => (process.env[n] || '').startsWith('S_YOUR_') || (process.env[n] || '').startsWith('G_YOUR_'));
  if (missing.length || placeholders.length) add('warn', '.env (live mode only)', `missing: ${missing.join(', ') || '-'}; placeholders: ${placeholders.join(', ') || '-'}`, 'Fill in testnet keys; npm run check:stellar can create and fund fresh ones');
  else add('ok', '.env (live mode only)', `present with ${need.join(', ')} (values not shown)`);
  let ignored = false;
  try {
    execFileSync('git', ['check-ignore', '-q', '.env'], { stdio: 'ignore' });
    ignored = true;
  } catch {}
  add(ignored ? 'ok' : 'fail', '.env git-ignored', ignored ? 'yes' : 'NO', 'Add .env to .gitignore before committing anything');
}

// 6. RPC reachability (skipped gracefully when offline)
try {
  const { TESTNET_RPC_URL, getHealth } = await import('../src/rpc.js');
  const ctl = AbortSignal.timeout(8000);
  const h = await getHealth({ retries: 0, fetchImpl: (u, init) => fetch(u, { ...init, signal: ctl }) });
  add('ok', 'testnet RPC', `${TESTNET_RPC_URL}: ${h.status}, ledgers ${h.oldestLedger}..${h.latestLedger} (retention ${h.ledgerRetentionWindow ?? '?'} ledgers)`);
} catch (e) {
  const tls = /certificate|UNABLE_TO_VERIFY|SELF_SIGNED/i.test(`${e.message} ${e.cause?.code ?? ''}`);
  add('skip', 'testnet RPC', `unreachable (${e.cause?.code || e.message}); live mode unavailable, offline demo still works`,
    tls ? 'Corporate TLS? PowerShell: $env:NODE_OPTIONS = "--use-system-ca"' : 'Check your network, or use the offline demo: npm run demo');
}

const icon = { ok: '[ok]  ', warn: '[warn]', fail: '[FAIL]', skip: '[skip]' };
for (const r of results) {
  console.log(`${icon[r.status]} ${r.name}: ${r.detail}`);
  if (r.next && r.status !== 'ok') console.log(`       next: ${r.next}`);
}
const failed = results.some((r) => r.status === 'fail');
console.log('');
console.log(failed ? 'Fix the [FAIL] items above.' : 'Next: npm run demo   (offline)   |   live mode: see README "Live mode"');
process.exitCode = failed ? 1 : 0;
