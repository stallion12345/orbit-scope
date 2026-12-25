// Recorded (offline demo) mode shows absolute UTC stamps "YYYY-MM-DD HH:mm UTC" everywhere; relative times only in live mode.
// The helpers are taken verbatim from public/app.js and evaluated in a sandbox, so this tests the shipped code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

function helpers(mode, nowIso) {
  const start = js.indexOf('const utc = ');
  const end = js.indexOf('const extLink');
  assert.ok(start > 0 && end > start, 'time helpers found in app.js');
  const ctx = { Intl, Date: class extends Date { static now() { return Date.parse(nowIso); } }, health: mode ? { mode } : null };
  ctx.Date.parse = Date.parse;
  vm.createContext(ctx);
  vm.runInContext(`${js.slice(start, end)}; this.stamp = stamp; this.ago = ago;`, ctx);
  return ctx;
}

const ISO = '2026-12-24T10:31:05Z';

test('recorded mode: absolute YYYY-MM-DD HH:mm UTC and no relative time', () => {
  const h = helpers('recorded', '2026-12-25T08:00:00Z');
  assert.equal(h.stamp(ISO), '2026-12-24 10:31 UTC');
  assert.match(h.stamp(ISO), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/);
  assert.equal(h.ago(ISO), '');
  assert.equal(h.stamp(null), '—');
});

test('unknown mode (health not loaded) falls back to absolute stamps, never relative', () => {
  const h = helpers(null, '2026-12-25T08:00:00Z');
  assert.equal(h.stamp(ISO), '2026-12-24 10:31 UTC');
  assert.equal(h.ago(ISO), '');
});

test('live mode keeps relative times next to the full UTC stamp', () => {
  const h = helpers('live', '2026-12-24T20:31:05Z');
  assert.equal(h.stamp(ISO), '2026-12-24 10:31:05 UTC');
  assert.equal(h.ago(ISO), '10 hours ago');
});

test('every displayed time goes through stamp()/ago(); nothing calls utc() or relative() directly', () => {
  const body = js.slice(js.indexOf('const extLink'));
  assert.doesNotMatch(body, /\butc\(/, 'utc() used outside stamp()');
  assert.doesNotMatch(body, /\brelative\(/, 'relative() used outside ago()');
  assert.doesNotMatch(body, /\} UTC`/, 'hand-appended " UTC" suffix');
});
