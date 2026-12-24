// A fake Stellar RPC built from the five real spike fixtures in docs/spike-raw/.
// It implements getHealth, getTransaction, getTransactions and getEvents (with the documented filter semantics:
// type, contractIds, topic segments with "*" and trailing "**") so the poller can be tested offline.
import { readFileSync } from 'node:fs';
import { xdr } from '@stellar/stellar-sdk';

export const FIXTURES = {
  'mpp-charge-pull': '029398dc4dfcfd622d5c48e0e3cdc7e1451a27a5412cf9192850b843716acd04',
  'mpp-charge-push': 'be6f151d7a01f458a7fcde67e22ea8014a581cdc16cb0d0d9d90de90cd3788ac',
  'mpp-session-open': '079443ea17f4b7d8ee11aae7a4ad6a75f538b6fd59ba8ad9ccf115fa85ba12e4',
  'mpp-session-close': '81beaf459264203d469027be9470fbe2ba494d901d2e672fbf7bfe7f18343537',
  x402: '2846dc930bc679933c759fed5b086293ab1397d4361c6d776508e596b4167761',
};

const read = (label, kind) => JSON.parse(readFileSync(new URL(`../../docs/spike-raw/${label}.${kind}.json`, import.meta.url), 'utf8'));
export const rawFixture = (label) => read(label, 'rpc');
export const analysisFixture = (label) => read(label, 'analysis');

function buildEvents() {
  const events = [];
  for (const [label, hash] of Object.entries(FIXTURES)) {
    const raw = rawFixture(label);
    const analysis = analysisFixture(label);
    raw.events.contractEventsXdr.flat().forEach((b64, i) => {
      const body = xdr.ContractEvent.fromXDR(b64, 'base64').body().v0();
      events.push({
        type: 'contract',
        ledger: raw.ledger,
        contractId: analysis.events[i].contractId,
        id: `${String(raw.ledger).padStart(19, '0')}-${String(i).padStart(10, '0')}`,
        txHash: hash,
        topic: body.topics().map((t) => t.toXDR('base64')),
        value: body.data().toXDR('base64'),
      });
    });
  }
  return events.sort((a, b) => (a.id < b.id ? -1 : 1));
}

function topicMatches(filter, topics) {
  const hasRest = filter[filter.length - 1] === '**';
  const segs = hasRest ? filter.slice(0, -1) : filter;
  if (hasRest ? topics.length < segs.length : topics.length !== segs.length) return false;
  return segs.every((s, i) => s === '*' || s === topics[i]);
}

function eventMatches(f, e) {
  if (f.type && f.type !== e.type) return false;
  if (f.contractIds && !f.contractIds.includes(e.contractId)) return false;
  if (f.topics && !f.topics.some((t) => topicMatches(t, e.topic))) return false;
  return true;
}

/** @returns {{ fetchImpl: typeof fetch, calls: string[] }} */
export function makeFakeRpc({ oldestLedger = 6296880, latestLedger = 6417400 } = {}) {
  const events = buildEvents();
  const txs = Object.entries(FIXTURES)
    .map(([label, hash]) => ({ ...rawFixture(label), txHash: hash }))
    .sort((a, b) => a.ledger - b.ledger);
  const calls = [];
  const handlers = {
    getHealth: () => ({ status: 'healthy', latestLedger, oldestLedger, ledgerRetentionWindow: 120960 }),
    getLatestLedger: () => ({ sequence: latestLedger }),
    getTransaction: ({ hash }) => {
      const label = Object.keys(FIXTURES).find((l) => FIXTURES[l] === hash);
      return label ? rawFixture(label) : { status: 'NOT_FOUND', latestLedger, oldestLedger };
    },
    getTransactions: ({ startLedger, pagination }) => {
      if (pagination?.cursor) return { transactions: [], latestLedger, oldestLedger, cursor: pagination.cursor };
      return { transactions: txs.filter((t) => t.ledger >= startLedger), latestLedger, oldestLedger, cursor: 'end' };
    },
    getEvents: ({ startLedger, endLedger, filters, pagination }) => {
      if (pagination?.cursor) return { events: [], latestLedger, oldestLedger, cursor: pagination.cursor };
      const out = events.filter((e) => e.ledger >= startLedger && e.ledger < endLedger && (filters || []).some((f) => eventMatches(f, e)));
      return { events: out, latestLedger, oldestLedger, cursor: 'end' };
    },
  };
  const fetchImpl = async (_url, init) => {
    const { method, params, id } = JSON.parse(init.body);
    calls.push(method);
    if (method === 'getEvents' && params.filters?.length > 5) throw new Error('fake rpc: more than 5 filters');
    const result = handlers[method](params || {});
    return { status: 200, json: async () => ({ jsonrpc: '2.0', id, result }) };
  };
  return { fetchImpl, calls };
}
