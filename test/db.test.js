import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb, closedAtIso } from '../src/db.js';

const fixture = (label) => JSON.parse(readFileSync(new URL(`../docs/spike-raw/${label}.rpc.json`, import.meta.url), 'utf8'));
const PULL = '029398dc4dfcfd622d5c48e0e3cdc7e1451a27a5412cf9192850b843716acd04';

const basePayment = (over = {}) => ({
  txHash: PULL,
  class: 'transfer',
  tier: 'unclassified',
  evidence: ['e1'],
  ruleVersion: 'test',
  asset: { chain: 'stellar', network: 'testnet', assetId: 'CDLZ' },
  amount: '1000000',
  payer: 'GA',
  payee: 'GB',
  origin: 'live',
  ledger: 6417000,
  ...over,
});

test('schema creates all tables', () => {
  const s = openDb(':memory:');
  const names = s.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name);
  for (const t of ['raw_tx', 'payment', 'channel', 'channel_tx', 'receipt', 'reconciliation_result', 'ingest_cursor']) {
    assert.ok(names.includes(t), `missing table ${t}`);
  }
  assert.equal(s.db.prepare('PRAGMA user_version').get().user_version, 2);
});

test('an older schema version is refused with clear instructions', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { DatabaseSync } = await import('node:sqlite');
  const dir = mkdtempSync(join(tmpdir(), 'orbitscope-'));
  const file = join(dir, 'old.db');
  const old = new DatabaseSync(file);
  old.exec('PRAGMA user_version = 1;');
  old.close();
  assert.throws(() => openDb(file), /delete it and run `npm run seed:fixtures`/);
  rmSync(dir, { recursive: true, force: true });
});

test('origin precedence: synthetic > recorded > live', () => {
  const s = openDb(':memory:');
  const raw = fixture('mpp-charge-pull');
  s.insertRawTx({ hash: PULL, raw, source: 'fixture', origin: 'live' });
  s.insertRawTx({ hash: PULL, raw, source: 'fixture', origin: 'recorded' });
  assert.equal(s.getRawTx(PULL).origin, 'recorded');
  s.insertRawTx({ hash: PULL, raw, source: 'fixture', origin: 'live' });
  assert.equal(s.getRawTx(PULL).origin, 'recorded');
  s.insertRawTx({ hash: PULL, raw, source: 'fixture', origin: 'synthetic' });
  assert.equal(s.getRawTx(PULL).origin, 'synthetic');
});

test('raw tx insert is idempotent and keeps the raw JSON unchanged', () => {
  const s = openDb(':memory:');
  const raw = fixture('mpp-charge-pull');
  s.insertRawTx({ hash: PULL, raw, source: 'fixture' });
  s.insertRawTx({ hash: PULL, raw: { ...raw, ledger: 1 }, source: 'other' });
  assert.equal(s.countRawTx(), 1);
  const row = s.getRawTx(PULL);
  assert.equal(row.ledger, 6417000);
  assert.equal(row.source, 'fixture');
  assert.deepEqual(row.raw, raw);
  assert.equal(row.closed_at, new Date(Number(raw.createdAt) * 1000).toISOString());
});

test('origin: synthetic wins over live, never the other way', () => {
  const s = openDb(':memory:');
  const raw = fixture('mpp-charge-pull');
  s.insertRawTx({ hash: PULL, raw, source: 'fixture', origin: 'live' });
  s.insertRawTx({ hash: PULL, raw, source: 'fixture', origin: 'synthetic' });
  assert.equal(s.getRawTx(PULL).origin, 'synthetic');
  s.insertRawTx({ hash: PULL, raw, source: 'fixture', origin: 'live' });
  assert.equal(s.getRawTx(PULL).origin, 'synthetic');
});

test('raw tx validation', () => {
  const s = openDb(':memory:');
  const raw = fixture('mpp-charge-pull');
  assert.throws(() => s.insertRawTx({ hash: 'abc', raw, source: 'f' }), TypeError);
  assert.throws(() => s.insertRawTx({ hash: PULL, raw: { ...raw, status: 'NOT_FOUND' }, source: 'f' }), RangeError);
  assert.throws(() => s.insertRawTx({ hash: PULL, raw, source: 'f', origin: 'test' }), RangeError);
  assert.throws(() => s.insertRawTx({ hash: PULL, raw: { ...raw, ledger: 1.5 }, source: 'f' }), RangeError);
});

test('payment upsert is idempotent and amounts stay exact TEXT', () => {
  const s = openDb(':memory:');
  s.insertRawTx({ hash: PULL, raw: fixture('mpp-charge-pull'), source: 'fixture' });
  const big = '170141183460469231731687303715884105727';
  s.upsertPayment(basePayment({ amount: big }));
  s.upsertPayment(basePayment({ amount: big }));
  const rows = s.listPayments();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amount, big);
  assert.equal(typeof rows[0].amount, 'string');
  assert.deepEqual(rows[0].evidence, ['e1']);
});

test('amount columns reject non-digit values at the database level', () => {
  const s = openDb(':memory:');
  s.insertRawTx({ hash: PULL, raw: fixture('mpp-charge-pull'), source: 'fixture' });
  for (const bad of ['1.5', '-1', '1e7', '', ' 1']) {
    assert.throws(() => s.upsertPayment(basePayment({ amount: bad })), /CHECK constraint failed/, `amount ${JSON.stringify(bad)}`);
  }
  // A JS number would be stored as REAL in a TEXT column of a STRICT table: rejected.
  assert.throws(() => s.upsertPayment(basePayment({ amount: 1000000 })), /cannot store REAL value in TEXT column|CHECK constraint failed|datatype mismatch/i);
});

test('payment requires its raw tx (foreign key) and a valid tier', () => {
  const s = openDb(':memory:');
  assert.throws(() => s.upsertPayment(basePayment()), /FOREIGN KEY/);
  s.insertRawTx({ hash: PULL, raw: fixture('mpp-charge-pull'), source: 'fixture' });
  assert.throws(() => s.upsertPayment(basePayment({ tier: 'certain' })), RangeError);
});

test('cursor round trip', () => {
  const s = openDb(':memory:');
  assert.equal(s.getCursor('poll'), null);
  s.setCursor('poll', 6417000);
  s.setCursor('poll', 6417100);
  assert.equal(s.getCursor('poll'), '6417100');
});

test('closedAtIso', () => {
  assert.equal(closedAtIso('0'), '1970-01-01T00:00:00.000Z');
  assert.equal(closedAtIso(1798108659), '2026-12-24T10:37:39.000Z');
  assert.equal(closedAtIso(undefined), null);
  assert.throws(() => closedAtIso('1.5'), RangeError);
});
