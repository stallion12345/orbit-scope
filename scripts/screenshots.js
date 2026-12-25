// Dashboard screenshots without Playwright: drives a locally installed Edge/Chrome through the Chrome DevTools
// Protocol (Node's built-in WebSocket; no dependency). Emulates real viewport widths (including a phone) and
// captures the full page height.
// Usage: node scripts/screenshots.js   (expects the demo on DEMO_URL, default http://127.0.0.1:3200,
//        and optionally the live API on LIVE_URL, default http://127.0.0.1:3201)
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DEMO = process.env.DEMO_URL || 'http://127.0.0.1:3200';
const LIVE = process.env.LIVE_URL || 'http://127.0.0.1:3201';
const X402 = '2846dc930bc679933c759fed5b086293ab1397d4361c6d776508e596b4167761';
// ?theme= overrides the saved theme for one page load (not persisted), so each shot is deterministic.
const SHOTS = [
  { file: 'desktop-dark.png', url: `${DEMO}/?theme=dark#/overview`, width: 1680 },
  { file: 'desktop-light.png', url: `${DEMO}/?theme=light#/overview`, width: 1680 },
  { file: 'live-dark.png', url: `${LIVE}/?theme=dark#/overview`, width: 1680 },
  { file: 'reconciliation-dark.png', url: `${DEMO}/?theme=dark#/reconciliation`, width: 1680 },
  { file: 'methodology-light.png', url: `${DEMO}/?theme=light#/methodology`, width: 1680 },
  { file: 'evidence-dialog.png', url: `${LIVE}/?theme=dark#tx=${X402}`, width: 1680, height: 1000, fullPage: false },
  { file: 'phone.png', url: `${DEMO}/?theme=dark#/overview`, width: 390, mobile: true },
  { file: 'phone-evidence.png', url: `${DEMO}/?theme=light#tx=${X402}`, width: 390, height: 844, mobile: true, fullPage: false },
];

const candidates = [
  process.env.SCREENSHOT_BROWSER,
  `${process.env['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
  `${process.env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
  `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const browser = candidates.find((p) => existsSync(p));
if (!browser) throw new Error('no Edge/Chrome found; set SCREENSHOT_BROWSER to a Chromium-based browser');

const profile = mkdtempSync(join(tmpdir(), 'orbitscope-shots-'));
const proc = spawn(browser, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  let port;
  for (let i = 0; i < 300 && !port; i++) { // up to 30 s: a cold browser start can be slow
    const f = join(profile, 'DevToolsActivePort');
    if (existsSync(f)) port = readFileSync(f, 'utf8').split('\n')[0].trim();
    else await sleep(100);
  }
  if (!port) throw new Error('browser did not open a DevTools port');
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map();
  const listeners = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    } else if (msg.method) listeners.forEach((l) => l(msg));
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    pending.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const once = (method) => new Promise((r) => {
    const l = (msg) => { if (msg.method === method) { listeners.splice(listeners.indexOf(l), 1); r(msg); } };
    listeners.push(l);
  });

  await send('Page.enable');
  mkdirSync('docs/screenshots', { recursive: true });
  for (const s of SHOTS) {
    const height = s.height ?? 900;
    await send('Emulation.setDeviceMetricsOverride', { width: s.width, height, deviceScaleFactor: 1, mobile: !!s.mobile });
    const loaded = once('Page.loadEventFired');
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: s.url });
    await loaded;
    // Wait until the dashboard says every section has rendered (body[data-ready]); give up after 15 s.
    for (let i = 0; i < 150; i++) {
      const ready = (await send('Runtime.evaluate', { expression: "document.body && document.body.dataset.ready === '1'", returnByValue: true })).result.value;
      if (ready) break;
      if (i === 149) console.warn(`  ${s.file}: dashboard did not signal ready; capturing anyway`);
      await sleep(100);
    }
    await sleep(200);
    let clip;
    if (s.fullPage !== false) {
      const { cssContentSize } = await send('Page.getLayoutMetrics');
      const full = Math.ceil(cssContentSize.height);
      await send('Emulation.setDeviceMetricsOverride', { width: s.width, height: full, deviceScaleFactor: 1, mobile: !!s.mobile });
      await sleep(300);
      clip = { x: 0, y: 0, width: s.width, height: full, scale: 1 };
    }
    const { data } = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip, captureBeyondViewport: true } : {}) });
    writeFileSync(`docs/screenshots/${s.file}`, Buffer.from(data, 'base64'));
    const scrollW = (await send('Runtime.evaluate', { expression: 'document.documentElement.scrollWidth', returnByValue: true })).result.value;
    console.log(`${s.file}: ${s.width}px wide${clip ? `, ${clip.height}px tall` : ''}; page scrollWidth ${scrollW}px${scrollW > s.width ? ' (HORIZONTAL OVERFLOW)' : ''}`);
    if (scrollW > s.width) {
      // Report the outermost elements that stick out of the viewport (descendants of a scroll container are fine).
      const expr = `(() => { const w = ${s.width}; const out = [];
        for (const e of document.querySelectorAll('body *')) {
          if (e.closest('.table-wrap') && !e.classList.contains('table-wrap')) continue;
          const r = e.getBoundingClientRect();
          if (r.right > w + 1 && !(e.parentElement && e.parentElement.getBoundingClientRect().right > w + 1)) out.push(e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.className ? '.' + String(e.className).split(' ').join('.') : '') + ' right=' + Math.round(r.right));
        } return out.slice(0, 8); })()`;
      console.log('  overflowing:', (await send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value);
    }
  }
  ws.close();
} finally {
  proc.kill();
  await sleep(500);
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch {
    console.warn(`could not remove temporary browser profile ${profile} (still locked); it is safe to delete later`);
  }
}
