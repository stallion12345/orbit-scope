// Optional local address labels from config/labels.json: { "G... or C...": "label" }.
// Labels are the operator's own notes; the dashboard shows them as "label (local config)". Invalid entries are
// skipped and reported, never guessed.
import { existsSync, readFileSync } from 'node:fs';
import { StrKey } from '@stellar/stellar-sdk';

export const DEFAULT_LABELS_FILE = new URL('../config/labels.json', import.meta.url);
const LABEL = /^[^\u0000-\u001f]{1,40}$/;

/** Parse a labels object. Returns { labels: Map, skipped: string[] }. */
export function parseLabels(obj) {
  const labels = new Map();
  const skipped = [];
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { labels, skipped: ['labels file must be a JSON object of address -> label'] };
  for (const [address, label] of Object.entries(obj)) {
    if (!(StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address))) skipped.push(`${address}: not a Stellar account (G...) or contract (C...) address`);
    else if (typeof label !== 'string' || !LABEL.test(label.trim())) skipped.push(`${address}: label must be 1-40 printable characters`);
    else labels.set(address, label.trim());
  }
  return { labels, skipped };
}

/** Load labels if the file exists; a missing file means no labels. */
export function loadLabels(file = DEFAULT_LABELS_FILE) {
  if (!existsSync(file)) return { labels: new Map(), skipped: [], present: false };
  try {
    return { ...parseLabels(JSON.parse(readFileSync(file, 'utf8'))), present: true };
  } catch (e) {
    return { labels: new Map(), skipped: [`could not read labels file: ${e.message}`], present: true };
  }
}
