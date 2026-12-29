// SQLite storage using Node's built-in node:sqlite (DatabaseSync). No extra dependency.
// node:sqlite is unflagged from Node 22.13.0 / 23.4.0 (still marked experimental; release candidate in 25.7.0).
// https://nodejs.org/api/sqlite.html
//
// Rules: raw data is stored first and never rewritten; everything else is derived and can be recomputed.
// Amounts are TEXT holding integer base units (CHECKed to be digits only). Tables are STRICT, so a JS number
// bound to an INTEGER column must be a lossless integer, and nothing is silently stored as REAL.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const SCHEMA_VERSION = 2;
// live:      fetched from the RPC by ingestion
// recorded:  real historical testnet transactions/receipts loaded from committed files in docs/spike-raw/
// synthetic: created by the traffic generator (npm run traffic), including deliberately injected faults
export const ORIGINS = Object.freeze(['live', 'recorded', 'synthetic']);
// When the same row is seen with different origins, the higher rank wins (a label is never downgraded).
export const ORIGIN_RANK = Object.freeze({ live: 0, recorded: 1, synthetic: 2 });
export const TIERS = Object.freeze(['unclassified', 'probable', 'structural', 'confirmed']);

const DIGITS = (col) => `CHECK (${col} IS NULL OR (${col} <> '' AND ${col} NOT GLOB '*[^0-9]*'))`;
const ORIGIN = `TEXT NOT NULL CHECK (origin IN ('live','recorded','synthetic'))`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS raw_tx (
  hash          TEXT PRIMARY KEY CHECK (length(hash) = 64 AND hash NOT GLOB '*[^0-9a-f]*'),
  ledger        INTEGER NOT NULL,
  closed_at     TEXT,              -- ISO-8601 UTC from the RPC createdAt
  status        TEXT NOT NULL,     -- RPC status: SUCCESS | FAILED
  raw_json      TEXT NOT NULL,     -- the RPC record exactly as received
  source        TEXT NOT NULL,     -- how it was fetched, e.g. rpc:getTransaction, rpc:getTransactions, fixture
  origin        ${ORIGIN},
  first_seen_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS payment (
  tx_hash              TEXT PRIMARY KEY REFERENCES raw_tx(hash),
  class                TEXT NOT NULL,
  tier                 TEXT NOT NULL CHECK (tier IN ('unclassified','probable','structural','confirmed')),
  evidence             TEXT NOT NULL,  -- JSON array of strings
  rule_version         TEXT NOT NULL,
  asset_chain          TEXT,
  asset_network        TEXT,
  asset_id             TEXT,
  amount               TEXT ${DIGITS('amount')},
  payer                TEXT,
  payee                TEXT,
  origin               ${ORIGIN},
  ledger               INTEGER NOT NULL,
  closed_at            TEXT,
  confirmed_receipt_id TEXT,           -- set by the reconciler (Task 5), never by the classifier
  derived_at           TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS payment_payee ON payment(payee);
CREATE INDEX IF NOT EXISTS payment_class ON payment(class, tier);

CREATE TABLE IF NOT EXISTS channel (
  contract_id            TEXT PRIMARY KEY,
  open_tx                TEXT,
  close_tx               TEXT,
  wasm_hash              TEXT,
  token                  TEXT,
  from_address           TEXT,
  to_address             TEXT,
  commitment_key         TEXT,
  refund_waiting_period  INTEGER,
  deposit                TEXT ${DIGITS('deposit')},
  withdrawn              TEXT ${DIGITS('withdrawn')},
  refunded               TEXT ${DIGITS('refunded')},
  status                 TEXT NOT NULL CHECK (status IN ('open','closing','closed')),
  open_ledger            INTEGER,
  close_ledger           INTEGER,
  close_effective_ledger INTEGER,
  evidence               TEXT NOT NULL,  -- JSON array of strings
  origin                 ${ORIGIN},
  derived_at             TEXT NOT NULL
) STRICT;

-- Which raw transactions touch which channel contract (lets channel state be recomputed from scratch).
CREATE TABLE IF NOT EXISTS channel_tx (
  contract_id TEXT NOT NULL,
  tx_hash     TEXT NOT NULL REFERENCES raw_tx(hash),
  PRIMARY KEY (contract_id, tx_hash)
) STRICT;

CREATE TABLE IF NOT EXISTS receipt (
  receipt_id    TEXT PRIMARY KEY,
  protocol      TEXT NOT NULL CHECK (protocol IN ('mpp-charge','mpp-session','x402')),
  merchant      TEXT NOT NULL,
  payer         TEXT,
  asset_chain   TEXT NOT NULL,
  asset_network TEXT NOT NULL,
  asset_id      TEXT NOT NULL,
  amount        TEXT NOT NULL ${DIGITS('amount')},
  reference     TEXT NOT NULL,
  resource      TEXT,
  reported_at   TEXT NOT NULL,
  received_at   TEXT NOT NULL,
  origin        ${ORIGIN},
  body_json     TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS receipt_reference ON receipt(reference);

CREATE TABLE IF NOT EXISTS reconciliation_result (
  subject_type    TEXT NOT NULL CHECK (subject_type IN ('receipt','tx','channel')),
  subject_id      TEXT NOT NULL,
  status          TEXT NOT NULL,
  asset_chain     TEXT,
  asset_network   TEXT,
  asset_id        TEXT,
  expected_amount TEXT ${DIGITS('expected_amount')},
  observed_amount TEXT ${DIGITS('observed_amount')},
  evidence        TEXT NOT NULL,  -- JSON
  rule_version    TEXT NOT NULL,
  computed_at     TEXT NOT NULL,
  PRIMARY KEY (subject_type, subject_id)
) STRICT;

CREATE TABLE IF NOT EXISTS ingest_cursor (
  name       TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
`;

const now = () => new Date().toISOString();

function assertOrigin(origin) {
  if (!ORIGINS.includes(origin)) throw new RangeError(`origin must be 'live' or 'synthetic', got ${JSON.stringify(origin)}`);
}

function assertLedger(ledger) {
  if (!Number.isSafeInteger(ledger) || ledger <= 0) throw new RangeError(`ledger must be a positive integer, got ${ledger}`);
}

/** RPC createdAt is unix seconds (string in getTransaction, number in getTransactions). */
export function closedAtIso(createdAt) {
  if (createdAt === undefined || createdAt === null || createdAt === '') return null;
  const s = String(createdAt);
  if (!/^[0-9]+$/.test(s)) throw new RangeError(`createdAt must be unix seconds, got ${JSON.stringify(createdAt)}`);
  return new Date(Number(s) * 1000).toISOString();
}

/**
 * Open (and migrate) a database. Use ':memory:' for tests.
 * @param {string} [path]
 */
export function openDb(path = process.env.ORBITSCOPE_DB || 'data/orbitscope.db') {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version > SCHEMA_VERSION) throw new Error(`database schema ${version} is newer than this code (${SCHEMA_VERSION})`);
  if (version !== 0 && version < SCHEMA_VERSION) {
    db.close();
    throw new Error(`database ${path} uses schema ${version}; this code needs ${SCHEMA_VERSION}. ` +
      'The database is a local, rebuildable cache: delete it and run `npm run seed:fixtures` (and re-ingest live data).');
  }
  db.exec(SCHEMA);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`);
  return makeStore(db);
}

/**
 * Open an EXISTING database file read-only (used by `npm run explain`). Unlike openDb it never creates the file,
 * never runs the schema script and never writes a pragma, so it changes nothing and cannot collide with a running
 * `npm start` or `npm run api`. Throws if the file's schema version is not the one this code expects.
 * @param {string} path
 */
export function openDbReadOnly(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version !== SCHEMA_VERSION) {
    db.close();
    throw new Error(`database ${path} uses schema ${version}; this code needs ${SCHEMA_VERSION}`);
  }
  return makeStore(db);
}

function makeStore(db) {
  const q = {
    insertRaw: db.prepare(`
      INSERT INTO raw_tx (hash, ledger, closed_at, status, raw_json, source, origin, first_seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(hash) DO UPDATE SET
        origin = CASE
          WHEN excluded.origin = 'synthetic' OR raw_tx.origin = 'synthetic' THEN 'synthetic'
          WHEN excluded.origin = 'recorded' OR raw_tx.origin = 'recorded' THEN 'recorded'
          ELSE 'live' END`),
    maxLedger: db.prepare('SELECT max(ledger) AS m FROM raw_tx'),
    minLedger: db.prepare('SELECT min(ledger) AS m FROM raw_tx'),
    listRawRows: db.prepare('SELECT hash, ledger, closed_at, status, origin, source FROM raw_tx ORDER BY ledger, hash'),
    getCursorRow: db.prepare('SELECT name, value, updated_at FROM ingest_cursor WHERE name = ?'),
    getRaw: db.prepare('SELECT * FROM raw_tx WHERE hash = ?'),
    listRawHashes: db.prepare('SELECT hash FROM raw_tx ORDER BY ledger, hash'),
    countRaw: db.prepare('SELECT count(*) AS n FROM raw_tx'),
    upsertPayment: db.prepare(`
      INSERT INTO payment (tx_hash, class, tier, evidence, rule_version, asset_chain, asset_network, asset_id,
                           amount, payer, payee, origin, ledger, closed_at, derived_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(tx_hash) DO UPDATE SET
        class = excluded.class, tier = excluded.tier, evidence = excluded.evidence, rule_version = excluded.rule_version,
        asset_chain = excluded.asset_chain, asset_network = excluded.asset_network, asset_id = excluded.asset_id,
        amount = excluded.amount, payer = excluded.payer, payee = excluded.payee, origin = excluded.origin,
        ledger = excluded.ledger, closed_at = excluded.closed_at, derived_at = excluded.derived_at`),
    getPayment: db.prepare('SELECT * FROM payment WHERE tx_hash = ?'),
    listPayments: db.prepare('SELECT * FROM payment ORDER BY ledger, tx_hash'),
    linkChannelTx: db.prepare('INSERT INTO channel_tx (contract_id, tx_hash) VALUES (?, ?) ON CONFLICT DO NOTHING'),
    channelTxs: db.prepare(`
      SELECT r.* FROM channel_tx c JOIN raw_tx r ON r.hash = c.tx_hash WHERE c.contract_id = ? ORDER BY r.ledger, r.hash`),
    upsertChannel: db.prepare(`
      INSERT INTO channel (contract_id, open_tx, close_tx, wasm_hash, token, from_address, to_address, commitment_key,
                           refund_waiting_period, deposit, withdrawn, refunded, status, open_ledger, close_ledger,
                           close_effective_ledger, evidence, origin, derived_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(contract_id) DO UPDATE SET
        open_tx = excluded.open_tx, close_tx = excluded.close_tx, wasm_hash = excluded.wasm_hash, token = excluded.token,
        from_address = excluded.from_address, to_address = excluded.to_address, commitment_key = excluded.commitment_key,
        refund_waiting_period = excluded.refund_waiting_period, deposit = excluded.deposit, withdrawn = excluded.withdrawn,
        refunded = excluded.refunded, status = excluded.status, open_ledger = excluded.open_ledger,
        close_ledger = excluded.close_ledger, close_effective_ledger = excluded.close_effective_ledger,
        evidence = excluded.evidence, origin = excluded.origin, derived_at = excluded.derived_at`),
    getChannel: db.prepare('SELECT * FROM channel WHERE contract_id = ?'),
    listChannels: db.prepare('SELECT * FROM channel ORDER BY open_ledger, contract_id'),
    insertReceipt: db.prepare(`
      INSERT INTO receipt (receipt_id, protocol, merchant, payer, asset_chain, asset_network, asset_id, amount, reference,
                           resource, reported_at, received_at, origin, body_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(receipt_id) DO NOTHING`),
    getReceipt: db.prepare('SELECT * FROM receipt WHERE receipt_id = ?'),
    listReceipts: db.prepare('SELECT * FROM receipt ORDER BY received_at, receipt_id'),
    clearConfirmations: db.prepare('UPDATE payment SET confirmed_receipt_id = NULL WHERE confirmed_receipt_id IS NOT NULL'),
    confirmPayment: db.prepare('UPDATE payment SET confirmed_receipt_id = ? WHERE tx_hash = ?'),
    clearReconciliation: db.prepare('DELETE FROM reconciliation_result'),
    insertReconciliation: db.prepare(`
      INSERT INTO reconciliation_result (subject_type, subject_id, status, asset_chain, asset_network, asset_id,
                                         expected_amount, observed_amount, evidence, rule_version, computed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    listReconciliation: db.prepare('SELECT * FROM reconciliation_result ORDER BY subject_type, subject_id'),
    getCursor: db.prepare('SELECT value FROM ingest_cursor WHERE name = ?'),
    setCursor: db.prepare(`
      INSERT INTO ingest_cursor (name, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`),
  };

  const parsePayment = (row) => row && { ...row, evidence: JSON.parse(row.evidence) };
  const parseChannel = (row) => row && { ...row, evidence: JSON.parse(row.evidence) };
  const parseReceipt = (row) => row && { ...row, body: JSON.parse(row.body_json) };
  const parseRecon = (row) => row && { ...row, evidence: JSON.parse(row.evidence) };

  return {
    db,
    close: () => db.close(),

    /** Store a raw RPC record. Raw JSON is never rewritten; re-inserting is a no-op except origin 'synthetic' wins. */
    insertRawTx({ hash, raw, source, origin = 'live' }) {
      if (!/^[0-9a-f]{64}$/.test(hash || '')) throw new TypeError(`invalid hash ${JSON.stringify(hash)}`);
      if (!raw || typeof raw !== 'object') throw new TypeError('raw must be the RPC record object');
      if (raw.status !== 'SUCCESS' && raw.status !== 'FAILED') throw new RangeError(`only SUCCESS/FAILED transactions are stored, got ${raw.status}`);
      if (typeof source !== 'string' || !source) throw new TypeError('source is required');
      assertOrigin(origin);
      assertLedger(raw.ledger);
      q.insertRaw.run(hash, raw.ledger, closedAtIso(raw.createdAt), raw.status, JSON.stringify(raw), source, origin, now());
    },
    getRawTx(hash) {
      const row = q.getRaw.get(hash);
      return row && { ...row, raw: JSON.parse(row.raw_json) };
    },
    listRawTxHashes: () => q.listRawHashes.all().map((r) => r.hash),
    countRawTx: () => q.countRaw.get().n,
    maxStoredLedger: () => q.maxLedger.get().m ?? null,
    minStoredLedger: () => q.minLedger.get().m ?? null,
    /** raw_tx rows without the raw JSON (cheap listing for the dashboard). */
    listRawRows: () => q.listRawRows.all().map((r) => ({ ...r })),
    getCursorRow: (name) => {
      const r = q.getCursorRow.get(name);
      return r ? { ...r } : null;
    },

    /**
     * Insert a validated receipt (src/receipts.js). Idempotent on receiptId:
     * returns 'created', 'exists' (identical body) or 'conflict' (same id, different body).
     */
    insertReceipt(r, { origin = 'live', receivedAt = now() } = {}) {
      assertOrigin(origin);
      const body = JSON.stringify(r);
      const existing = q.getReceipt.get(r.receiptId);
      if (existing) return existing.body_json === body ? 'exists' : 'conflict';
      q.insertReceipt.run(
        r.receiptId, r.protocol, r.merchant, r.payer ?? null, r.asset.chain, r.asset.network, r.asset.assetId, r.amount,
        r.reference, r.resource ?? null, r.reportedAt, receivedAt, origin, body,
      );
      return 'created';
    },
    getReceipt: (id) => parseReceipt(q.getReceipt.get(id)),
    listReceipts: () => q.listReceipts.all().map(parseReceipt),

    /** Replace all reconciliation results and payment confirmations in one transaction (idempotent). */
    replaceReconciliation({ results, confirmations }) {
      db.exec('BEGIN');
      try {
        q.clearConfirmations.run();
        for (const { txHash, receiptId } of confirmations) q.confirmPayment.run(receiptId, txHash);
        q.clearReconciliation.run();
        const at = now();
        for (const r of results) {
          q.insertReconciliation.run(
            r.subjectType, r.subjectId, r.status, r.asset?.chain ?? null, r.asset?.network ?? null, r.asset?.assetId ?? null,
            r.expectedAmount ?? null, r.observedAmount ?? null, JSON.stringify(r.evidence), r.ruleVersion, at,
          );
        }
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    listReconciliation: () => q.listReconciliation.all().map(parseRecon),

    upsertPayment(p) {
      if (!TIERS.includes(p.tier)) throw new RangeError(`invalid tier ${p.tier}`);
      if (!Array.isArray(p.evidence) || p.evidence.some((e) => typeof e !== 'string')) throw new TypeError('evidence must be an array of strings');
      assertOrigin(p.origin);
      assertLedger(p.ledger);
      const a = p.asset || {};
      q.upsertPayment.run(
        p.txHash, p.class, p.tier, JSON.stringify(p.evidence), p.ruleVersion,
        a.chain ?? null, a.network ?? null, a.assetId ?? null,
        p.amount ?? null, p.payer ?? null, p.payee ?? null, p.origin, p.ledger, p.closedAt ?? null, now(),
      );
    },
    getPayment: (txHash) => parsePayment(q.getPayment.get(txHash)),
    listPayments: () => q.listPayments.all().map(parsePayment),

    linkChannelTx: (contractId, txHash) => q.linkChannelTx.run(contractId, txHash),
    listChannelRawTxs: (contractId) => q.channelTxs.all(contractId).map((r) => ({ ...r, raw: JSON.parse(r.raw_json) })),
    upsertChannel(c) {
      assertOrigin(c.origin);
      q.upsertChannel.run(
        c.contractId, c.openTx ?? null, c.closeTx ?? null, c.wasmHash ?? null, c.token ?? null, c.fromAddress ?? null,
        c.toAddress ?? null, c.commitmentKey ?? null, c.refundWaitingPeriod ?? null, c.deposit ?? null, c.withdrawn ?? null,
        c.refunded ?? null, c.status, c.openLedger ?? null, c.closeLedger ?? null, c.closeEffectiveLedger ?? null,
        JSON.stringify(c.evidence ?? []), c.origin, now(),
      );
    },
    getChannel: (contractId) => parseChannel(q.getChannel.get(contractId)),
    listChannels: () => q.listChannels.all().map(parseChannel),

    getCursor: (name) => q.getCursor.get(name)?.value ?? null,
    setCursor: (name, value) => q.setCursor.run(name, String(value), now()),
  };
}
