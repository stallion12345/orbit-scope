// WCAG 2.x contrast check computed from the dashboard's own CSS variables, for both themes.
// Text pairs need 4.5:1 (AA, normal text). Non-text indicators (focus ring, chart colours) need 3:1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

function vars(selector) {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `block ${selector} not found`);
  const body = css.slice(start, css.indexOf('}', start));
  const out = {};
  for (const m of body.matchAll(/--([a-z0-9_-]+):\s*(#[0-9a-fA-F]{6})/g)) out[m[1]] = m[2];
  return out;
}
const dark = vars(':root');
const light = { ...dark, ...vars('[data-theme="light"]') };

const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
export const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

const TEXT_PAIRS = [
  ['text', 'bg'], ['text', 'surface'], ['text', 'surface-2'],
  ['muted', 'bg'], ['muted', 'surface'], ['muted', 'surface-2'],
  ['accent', 'bg'], ['accent', 'surface'], ['accent', 'surface-2'],
  ['on-accent', 'accent-strong'], ['tooltip-fg', 'tooltip-bg'],
  ...['ok', 'warn', 'info', 'neutral', 'bad', 'violet'].map((b) => [`b-${b}-fg`, `b-${b}-bg`]),
  ['b-warn-fg', 'surface'], ['b-warn-fg', 'surface-2'], // dashed "inferred" badge sits on the card
  ['b-bad-fg', 'surface-2'],
];
TEXT_PAIRS.push(['accent', 'chip-blue-bg'], ['accent', 'nav-active-bg'], ['text', 'nav-active-bg'],
  ['b-warn-fg', 'surface'], ['b-bad-fg', 'surface'], ['b-ok-fg', 'surface']);
const NEON = ['blue', 'purple', 'cyan', 'emerald', 'amber', 'red', 'slate'];
const NON_TEXT = [['focus', 'bg'], ['focus', 'surface'], ['focus', 'surface-2'],
  ...['mpp_charge', 'x402', 'mpp_channel_open', 'mpp_channel_close', 'transfer', 'other'].map((c) => [`c-${c}`, 'surface']),
  // neon palette tokens are used for fills, borders, icons and chart marks: >= 3:1 against the card surface
  ...NEON.map((c) => [c, 'surface'])];

test('palette tokens from the reference are defined (dark) and neon tokens are never used as text colour', () => {
  assert.deepEqual(
    ['midnight', 'navy', 'blue', 'purple', 'cyan', 'emerald', 'amber', 'offwhite', 'red'].map((k) => dark[k]?.toUpperCase()),
    ['#020817', '#071426', '#2563EB', '#7C3AED', '#06B6D4', '#10B981', '#F59E0B', '#F1F5F9', '#EF4444'],
  );
  const textUse = [...css.matchAll(/(?<![-\w])color:\s*var\(--([a-z-]+)\)/g)].map((m) => m[1]);
  for (const t of textUse) assert.ok(!NEON.includes(t), `neon token --${t} used as a text colour`);
});

for (const [name, theme] of [['dark', dark], ['light', light]]) {
  test(`${name} theme: text colours meet WCAG AA 4.5:1`, () => {
    for (const [fg, bg] of TEXT_PAIRS) {
      assert.ok(theme[fg] && theme[bg], `missing --${fg} or --${bg}`);
      const r = ratio(theme[fg], theme[bg]);
      assert.ok(r >= 4.5, `${name}: --${fg} ${theme[fg]} on --${bg} ${theme[bg]} is ${r.toFixed(2)}:1`);
    }
  });
  test(`${name} theme: focus ring and chart colours meet 3:1`, () => {
    for (const [fg, bg] of NON_TEXT) {
      const r = ratio(theme[fg], theme[bg]);
      assert.ok(r >= 3, `${name}: --${fg} ${theme[fg]} on --${bg} ${theme[bg]} is ${r.toFixed(2)}:1`);
    }
  });
}

test('the contrast helper matches known WCAG values', () => {
  assert.equal(ratio('#000000', '#ffffff').toFixed(1), '21.0');
  assert.equal(ratio('#777777', '#ffffff').toFixed(2), '4.48');
});
