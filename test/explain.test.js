// npm run explain: one transaction of each demo class, text/JSON parity, the unknown-hash case, and the CLI itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, openDbReadOnly } from '../src/db.js';
import { seedFixtures } from '../src/seed.js';
import { loadWatchConfig } from '../src/watch.js';
import { CONFIRM_LINE, explainTransaction, formatExplanation, notFoundResult, formatNotFound, ingestCommand } from '../src/explain.js';

const SCRIPT = fileURLToPath(new URL('../scripts/explain.js', import.meta.url));
const watch = loadWatchConfig({ env: {} }); // same facilitator list and wasm hashes as `npm start`, no merchants from the environment

// Transactions from the README evidence table (all in the offline demo).
const H = {
  x402Probable: '2846dc930bc679933c759fed5b086293ab1397d4361c6d776508e596b4167761', // recorded, no receipt
  x402Confirmed: 'd424d16bcfaf168a71c7ca204488b726848254cc28f4bfa8f6b8a68a962beaa8', // synthetic, matched receipt
  chargeConfirmed: 'c6e66eaaee005ec20b91aa77c6d86fd1a518b77ccec54f6c4e3ea845c4787f7d', // MPP charge, matched + duplicate claim
  chargeSponsored: 'f9be4c245d411d0e28f687fed72b7dfafd51330d717ad3dd3576724794349185', // sponsored MPP charge, recorded
  plainTransfer: '6e360748686821916b81991d3a7634413641f334ce0130fc4ff1cb1540e015c4', // misreported receipt (amount_mismatch)
  channelOpen: 'eaa438eba3a2592d0cf2a360a6db90705a979df4df28ddd520d84df16355b3ff',
  channelClose: 'c366fb604e8eac97d47a1a8c960a7a14a2716291b8baebbfea9bb90e57b2ddf5',
  unknown: `${'0'.repeat(63)}1`,
};

function demoStore() {
  const store = openDb(':memory:');
  seedFixtures(store, { watch });
  return store;
}

test('plain transfer: the ledger alone cannot tell what it was; the misreported receipt is shown', () => {
  const store = demoStore();
  const x = explainTransaction(store, H.plainTransfer);
  assert.equal(x.class, 'transfer');
  assert.equal(x.tier, 'unclassified');
  assert.equal(x.effectiveTier, 'unclassified');
  assert.equal(x.effectiveClass, 'transfer');
  assert.match(x.ledgerAlone, /cannot tell what this was/);
  assert.match(x.ledgerAlone, /look identical on-chain/);
  assert.ok(x.evidence.length > 0 && x.evidence.every((l) => typeof l === 'string'));
  assert.deepEqual(x.reconciliation.map((r) => [r.kind, r.status]), [['receipt', 'amount_mismatch']]);
  assert.equal(x.toConfirm, CONFIRM_LINE);
  const text = formatExplanation(x);
  assert.match(text, /^Tier\s+unclassified$/m);
  assert.match(text, /^Effective tier\s+unclassified$/m);
  assert.match(text, /cannot tell what this was/);
  assert.match(text, /amount_mismatch/);
  assert.ok(text.split('\n').includes(CONFIRM_LINE), 'the confirm sentence is printed as its own line');
  store.close();
});

test('MPP charge (confirmed by receipt): on-chain it is an ordinary transfer, and the duplicate claim is listed too', () => {
  const store = demoStore();
  for (const hash of [H.chargeConfirmed, H.chargeSponsored]) {
    const x = explainTransaction(store, hash);
    assert.equal(x.class, 'transfer', 'the classifier cannot see MPP');
    assert.equal(x.tier, 'unclassified');
    assert.equal(x.effectiveClass, 'mpp_charge');
    assert.equal(x.effectiveTier, 'confirmed');
    assert.ok(x.confirmedByReceipt);
    assert.match(x.ledgerAlone, /cannot tell what this was/);
    assert.match(x.ledgerAlone, new RegExp(x.confirmedByReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(x.toConfirm, null);
    assert.match(formatExplanation(x), new RegExp(`Confirmed by receipt ${x.confirmedByReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  }
  const dup = explainTransaction(store, H.chargeConfirmed);
  assert.deepEqual(dup.reconciliation.map((r) => r.status).sort(), ['duplicate_reference', 'matched']);
  store.close();
});

test('x402: probable without a receipt, confirmed with one; the ledger alone cannot prove x402', () => {
  const store = demoStore();
  const p = explainTransaction(store, H.x402Probable);
  assert.equal(p.class, 'x402');
  assert.equal(p.tier, 'probable');
  assert.equal(p.effectiveTier, 'probable');
  assert.match(p.ledgerAlone, /cannot prove this was x402/);
  assert.ok(p.evidence.some((l) => /^R3:/.test(l)));
  // no receipt references it; the reconciler flags the transfer to a watched merchant as unreported (as the README says)
  assert.deepEqual(p.reconciliation.map((r) => [r.kind, r.status, r.receiptId]), [['ledger-only', 'unreported', null]]);
  assert.equal(p.toConfirm, CONFIRM_LINE);
  assert.match(formatExplanation(p), /No receipt references it; ledger-only result: unreported/);

  const c = explainTransaction(store, H.x402Confirmed);
  assert.equal(c.class, 'x402');
  assert.equal(c.tier, 'probable', 'the classifier tier does not change');
  assert.equal(c.effectiveTier, 'confirmed');
  assert.equal(c.effectiveClass, 'x402');
  assert.deepEqual(c.reconciliation.map((r) => r.status), ['matched']);
  assert.equal(c.toConfirm, null);
  store.close();
});

test('channel open and close: structural, with the channel reconciliation and a note that receipts do not confirm them', () => {
  const store = demoStore();
  const open = explainTransaction(store, H.channelOpen);
  assert.equal(open.class, 'mpp_channel_open');
  assert.equal(open.tier, 'structural');
  assert.equal(open.effectiveTier, 'structural');
  assert.match(open.ledgerAlone, /locked in the channel/);
  assert.match(open.ledgerAlone, /not that MPP is used/);

  const close = explainTransaction(store, H.channelClose);
  assert.equal(close.class, 'mpp_channel_close');
  assert.equal(close.tier, 'structural');
  assert.match(close.ledgerAlone, /off-chain and are not visible/);

  for (const x of [open, close]) {
    assert.equal(x.toConfirm, null);
    assert.match(x.confirmNote, /cannot confirm this kind of transaction/);
    assert.equal(x.reconciliation.length, 1);
    assert.equal(x.reconciliation[0].kind, 'channel');
    assert.equal(x.reconciliation[0].status, 'session_settled');
    assert.ok(x.evidence.length > 0);
    assert.doesNotMatch(formatExplanation(x), /To confirm this payment/);
  }
  store.close();
});

test('every demo transaction explains cleanly, in ASCII, and text and JSON carry the same facts', () => {
  const store = demoStore();
  const payments = store.listPayments();
  assert.equal(payments.length, 12);
  for (const p of payments) {
    const x = explainTransaction(store, p.tx_hash);
    const text = formatExplanation(x);
    assert.ok(/^[\x09\x0a\x20-\x7e]*$/.test(text), `${p.tx_hash} text is ASCII only`);
    assert.ok(x.ledgerAlone.length > 0);
    assert.ok(x.evidence.length > 0);
    assert.ok(text.includes(x.transactionHash) && text.includes(x.tier) && text.includes(x.effectiveTier) && text.includes(x.class));
    // JSON round-trips without loss
    assert.deepEqual(JSON.parse(JSON.stringify(x)), x);
    // exactly one of: the confirm sentence, a confirmed-by line, or the "cannot confirm" note
    const kinds = [x.toConfirm, x.confirmedByReceipt, x.confirmNote].filter(Boolean).length;
    assert.equal(kinds, 1, `${p.tx_hash} has exactly one confirmation line`);
  }
  store.close();
});

test('unknown hash: not in the local database, how to ingest it', () => {
  const store = demoStore();
  assert.equal(explainTransaction(store, H.unknown), null);
  const nf = notFoundResult(H.unknown, ['data/demo.db']);
  assert.equal(nf.found, false);
  assert.equal(nf.ingestCommand, `npm run ingest -- --hash ${H.unknown}`);
  assert.equal(ingestCommand(H.unknown), nf.ingestCommand);
  const text = formatNotFound(nf);
  assert.match(text, /is not in the local database/);
  assert.match(text, /npm run ingest -- --hash 0{63}1/);
  store.close();
});

test('a stored but not yet classified transaction says so', () => {
  const store = demoStore();
  const row = store.getRawTx(H.plainTransfer);
  const fresh = openDb(':memory:');
  fresh.insertRawTx({ hash: H.plainTransfer, raw: row.raw, source: 'test', origin: 'synthetic' });
  const x = explainTransaction(fresh, H.plainTransfer);
  assert.equal(x.classified, false);
  assert.match(formatExplanation(x), /has not been classified yet\. Run: npm run derive/);
  store.close();
  fresh.close();
});

test('openDbReadOnly: reads next to an open writer, refuses writes, never creates a file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orbitscope-ro-'));
  const file = join(dir, 'x.db');
  let writer;
  try {
    assert.throws(() => openDbReadOnly(file));
    assert.equal(existsSync(file), false, 'a missing file is not created');
    writer = openDb(file); // stays open, like `npm start` serving this file
    seedFixtures(writer, { watch });
    const ro = openDbReadOnly(file);
    assert.equal(ro.listPayments().length, 12);
    assert.ok(explainTransaction(ro, H.plainTransfer));
    assert.throws(() => ro.insertRawTx({ hash: H.unknown, raw: { ledger: 1, createdAt: '1766534400', status: 'SUCCESS' }, source: 'test', origin: 'live' }), /readonly/i);
    ro.close();
    assert.equal(writer.listPayments().length, 12, 'the writer is unaffected');
  } finally {
    try { writer?.close(); } catch { /* already closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* a locked WAL file on Windows is harmless */ }
  }
});

test('CLI: exit codes, --json, and no writes to the database', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orbitscope-explain-'));
  const dbFile = join(dir, 'demo.db');
  const env = { ...process.env };
  delete env.ORBITSCOPE_DB;
  // Each run imports the Stellar SDKs (several seconds), so the runs go in parallel.
  const run = (...args) => new Promise((resolve) => {
    execFile(process.execPath, ['--disable-warning=ExperimentalWarning', SCRIPT, ...args], { encoding: 'utf8', timeout: 120000, env }, (err, stdout, stderr) => {
      resolve({ status: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout, stderr });
    });
  });
  try {
    const seeded = openDb(dbFile);
    seedFixtures(seeded, { watch });
    const snapshot = () => JSON.stringify([seeded.listPayments(), seeded.listReceipts(), seeded.listReconciliation(), seeded.listChannels(), seeded.listRawRows()]);
    const before = snapshot();
    seeded.close();

    const [ok, js, missing, missingJson, noArgs, badHash, nofile] = await Promise.all([
      run(H.plainTransfer, '--db', dbFile),
      run(H.x402Probable, '--json', '--db', dbFile),
      run(H.unknown, '--db', dbFile),
      run(H.unknown, '--json', '--db', dbFile),
      run(),
      run('not-a-hash'),
      run(H.plainTransfer, '--db', join(dir, 'nope.db')),
    ]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /^Database\s+.*demo\.db$/m);
    assert.match(ok.stdout, /cannot tell what this was/);
    assert.ok(ok.stdout.split('\n').map((l) => l.trim()).includes(CONFIRM_LINE));

    assert.equal(js.status, 0, js.stderr);
    const parsed = JSON.parse(js.stdout);
    assert.equal(parsed.found, true);
    assert.equal(parsed.class, 'x402');
    assert.equal(parsed.tier, 'probable');
    assert.equal(parsed.effectiveTier, 'probable');
    assert.equal(parsed.toConfirm, CONFIRM_LINE);
    assert.ok(parsed.evidence.length > 0);
    assert.match(parsed.database, /demo\.db$/);

    assert.equal(missing.status, 1);
    assert.match(missing.stdout, /is not in the local database/);
    assert.ok(missing.stdout.includes(`npm run ingest -- --hash ${H.unknown}`));

    assert.equal(missingJson.status, 1);
    assert.deepEqual([JSON.parse(missingJson.stdout).found, JSON.parse(missingJson.stdout).ingestCommand], [false, `npm run ingest -- --hash ${H.unknown}`]);

    assert.equal(noArgs.status, 2, 'no hash is a usage error');
    assert.equal(badHash.status, 2, 'a malformed hash is a usage error');
    assert.equal(nofile.status, 2);
    assert.equal(existsSync(join(dir, 'nope.db')), false, 'a missing database file is not created');

    const again = openDb(dbFile);
    const after = JSON.stringify([again.listPayments(), again.listReceipts(), again.listReconciliation(), again.listChannels(), again.listRawRows()]);
    again.close();
    assert.equal(after, before, 'explain changed nothing in the database');
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* a locked WAL file on Windows is harmless */ }
  }
});
