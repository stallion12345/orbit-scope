// Fetch the x402 facilitator's own /supported endpoint and cache its Stellar signer accounts in
// config/facilitators.json. The classifier and poller read only this cached file (no network at classify time).
// Usage: node scripts/refresh-facilitators.js [facilitatorBaseUrl]
// Default URL is the @x402/core default facilitator (https://x402.org/facilitator), which needs no account or key.
import { writeFileSync, mkdirSync } from 'node:fs';
import { parseSupportedResponse } from '../src/facilitators.js';

const base = (process.argv[2] || 'https://x402.org/facilitator').replace(/\/+$/, '');
const url = `${base}/supported`;
const res = await fetch(url);
if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
const supported = await res.json();
const entry = parseSupportedResponse(supported, { url: base, fetchedAt: new Date().toISOString() });

mkdirSync('config', { recursive: true });
const file = 'config/facilitators.json';
writeFileSync(file, JSON.stringify({ facilitators: [entry] }, null, 2) + '\n', 'utf8');
console.log(`saved ${file}`);
console.log(JSON.stringify(entry, null, 2));
