// Static checks on the dashboard files: wording rules, navigation, and safe DOM insertion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TIER_HELP, CLASS_LABELS, STATUS_HELP, ORIGIN_HELP } from '../src/views.js';

const read = (f) => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
const html = read('index.html');
const js = read('app.js');
const css = read('styles.css');
const allCopy = [html, js, JSON.stringify({ TIER_HELP, CLASS_LABELS, STATUS_HELP, ORIGIN_HELP })].join('\n');

test('banned wording is absent from the dashboard and its help texts', () => {
  for (const re of [/no monetary value/i, /welcome back/i, /happy path/i, /\bevil\b/i, /attacker/i, /real[- ]time/i, /complete picture/i, /\bUSD\b/, /\$\d/, /fiat/i]) {
    // "fiat" may only appear in the sentence that says no fiat values are shown
    const hits = allCopy.split('\n').filter((l) => re.test(l) && !/No fiat values are shown/.test(l));
    assert.deepEqual(hits, [], `found ${re}`);
  }
  assert.doesNotMatch(allCopy, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u, 'no emoji');
});

test('navigation has exactly the five pages, and every internal link points to one of them', () => {
  const nav = [...html.matchAll(/data-nav="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(nav, ['overview', 'payments', 'channels', 'reconciliation', 'methodology']);
  const pages = new Set([...html.matchAll(/data-page="([a-z]+)"/g)].map((m) => m[1]));
  assert.deepEqual([...pages].sort(), [...nav].sort());
  for (const m of [...html.matchAll(/href="#\/([a-z]+)"/g), ...js.matchAll(/href: '#\/([a-z]+)'/g)]) assert.ok(pages.has(m[1]), `link to missing page ${m[1]}`);
  for (const m of html.matchAll(/href="(\/[^"]+)"/g)) assert.match(m[1], /^\/(styles\.css|api\/export\/(payments|reconciliation)\.csv)$/, `unexpected link ${m[1]}`);
});

test('required copy is present', () => {
  assert.match(html, /Agent payment observability for Stellar/);
  assert.match(html, /Stellar Testnet/);
  assert.match(html, /<h2 id="exceptions-h" class="card-title">Exceptions<\/h2>/);
  assert.doesNotMatch(html, /Needs attention/);
  assert.match(ORIGIN_HELP.synthetic, /fault-injection cases/);
  assert.equal(TIER_HELP.probable, 'probable: submitted by a known x402 facilitator, not confirmed by a receipt');
  for (const t of ['unclassified', 'probable', 'structural', 'confirmed']) assert.ok(TIER_HELP[t].startsWith(`${t}:`));
});

test('no innerHTML, no inline handlers or styles, no external resources', () => {
  const code = js.replace(/^\s*\/\/.*$/gm, ''); // ignore comments
  assert.doesNotMatch(code, /\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write/);
  assert.doesNotMatch(html, /\son[a-z]+=|\sstyle=|<script>(?!<\/script>)/);
  assert.doesNotMatch(html + css, /https?:\/\/(?!stellar\.expert)/, 'no CDN or external fonts');
  assert.doesNotMatch(css, /@import|@font-face|url\(/);
});

test('motion respects prefers-reduced-motion and theme storage is guarded', () => {
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\)/);
  assert.doesNotMatch(css.replace(/@media \(prefers-reduced-motion: no-preference\) \{[^}]*\{[^}]*\}\s*\}/, ''), /transition|animation/);
  for (const m of js.matchAll(/localStorage\.[a-zA-Z]+\(/g)) {
    const before = js.slice(Math.max(0, m.index - 80), m.index);
    assert.match(before, /try \{\s*(const t = )?$/, 'localStorage access must be inside try');
  }
});

test('dashboard files are clean UTF-8 (no mojibake from a wrong-encoding round trip)', () => {
  for (const [name, text] of [['index.html', html], ['app.js', js], ['styles.css', css]]) {
    assert.doesNotMatch(text, /[\u00c2\u00c3\u00e2][\u0080-\u00bf\u2013-\u2122]/, `${name} contains mojibake`);
  }
});

test('Task 13 copy and controls: subtitle, footer, time range, live-only refresh, no plan or account card', () => {
  assert.match(html, /Observability for x402 and MPP payments on Stellar/);
  assert.match(html, /Stellar Testnet\. Data from the Stellar RPC and merchant-reported receipts\. Transaction links open stellar\.expert\./);
  assert.match(html, /id="app-version"/);
  assert.match(js, /OrbitScope v\$\{meta\.version\}/);
  assert.match(html, /<select id="range">[\s\S]*value="all"[\s\S]*value="24h"[\s\S]*value="7d"/);
  assert.match(html, /<label class="control" id="refresh-control" hidden>/, 'refresh selector hidden by default');
  assert.match(js, /\$\('refresh-control'\)\.hidden = health\?\.mode !== 'live'/);
  assert.match(html, /<select id="volume-asset">[\s\S]*XLM[\s\S]*USDC/);
  assert.match(html, /<select id="volume-unit">[\s\S]*hour[\s\S]*day/);
  assert.doesNotMatch(html + js, /\bplan\b|upgrade|account card|\bPro\b|sign in|log in/i);
});

test('sparkline and delta are drawn only from server data, never synthesised in the browser', () => {
  // the browser renders a sparkline / delta only when the API returned one (non-null)
  assert.match(js, /spark: v\.sparkline \? sparkSvg\(v\.sparkline/);
  assert.match(js, /if \(!d\) return null;/);
  assert.doesNotMatch(js, /Math\.random|bezier|catmull|curveTo|quadraticCurve/i, 'no random data and no curve smoothing');
});
