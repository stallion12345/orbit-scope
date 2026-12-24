// npm run scan:secrets — fail if any tracked file, or any blob in git history, looks like it contains a secret.
// Patterns: Stellar secret seed (S + 55 base32 chars), Google API key (AIza + 35 chars), PEM private key header.
// Also fails if .env is not git-ignored or is tracked, and if any value from the local .env *_SECRET keys appears
// in a tracked file. Matches are reported by location with the value masked; secrets are never printed.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });
// Built from parts so this file never matches itself.
const PATTERNS = [
  { name: 'Stellar secret seed', re: new RegExp('(?<![A-Z2-7])S[A-Z2-7]{55}(?![A-Z2-7])', 'g') },
  // AIza keys are 39 chars of [A-Za-z0-9_-]. Requiring non-base64 neighbours avoids hits inside base64 XDR blobs.
  { name: 'Google API key', re: new RegExp('(?<![A-Za-z0-9+/_-])' + 'AI' + 'za[0-9A-Za-z_-]{35}(?![A-Za-z0-9+/_-])', 'g') },
  { name: 'private key header', re: new RegExp('-----BEGIN ' + '([A-Z ]*)PRIVATE KEY-----', 'g') },
];
const mask = (s) => `${s.slice(0, 2)}…(${s.length} chars)`;
const findings = [];

function scanText(text, where) {
  for (const { name, re } of PATTERNS) {
    for (const m of text.matchAll(re)) findings.push({ where, name, value: mask(m[0]) });
  }
}

// 1. tracked files at HEAD and in the working tree
const files = git('ls-files', '-z').split('\0').filter(Boolean);
for (const f of files) {
  if (!existsSync(f)) continue;
  const buf = readFileSync(f);
  if (buf.includes(0)) continue; // binary
  scanText(buf.toString('utf8'), f);
}

// 2. every blob in the repository object store (all history, including unreachable objects)
const paths = new Map();
for (const line of git('rev-list', '--objects', '--all').split('\n').filter(Boolean)) {
  const [sha, ...p] = line.split(' ');
  if (p.length) paths.set(sha, p.join(' '));
}
const blobs = git('cat-file', '--batch-all-objects', '--batch-check=%(objectname) %(objecttype)')
  .split('\n').filter((l) => l.endsWith(' blob')).map((l) => l.split(' ')[0]);
let historyBlobs = 0;
for (const sha of blobs) {
  const path = paths.get(sha) ?? '(unreachable)';
  historyBlobs++;
  const content = execFileSync('git', ['cat-file', 'blob', sha], { maxBuffer: 1024 * 1024 * 1024 });
  if (content.includes(0)) continue;
  scanText(content.toString('utf8'), `history:${sha.slice(0, 10)}:${path}`);
}

// 3. commit messages
scanText(git('log', '--all', '--format=%H %B'), 'commit messages');

// 4. .env must be ignored and untracked
let envIgnored = false;
try {
  execFileSync('git', ['check-ignore', '-q', '.env'], { stdio: 'ignore' });
  envIgnored = true;
} catch {}
if (!envIgnored) findings.push({ where: '.gitignore', name: '.env is not git-ignored', value: '' });
if (files.includes('.env')) findings.push({ where: '.env', name: '.env is tracked by git', value: '' });

// 5. local secret values must not appear in tracked files
if (existsSync('.env')) {
  const secrets = readFileSync('.env', 'utf8').split(/\r?\n/)
    .map((l) => l.match(/^\s*([A-Z0-9_]*SECRET[A-Z0-9_]*)\s*=\s*(\S+)\s*$/))
    .filter((m) => m && m[2].length >= 16 && !m[2].startsWith('S_YOUR_'));
  for (const f of files) {
    if (!existsSync(f)) continue;
    const text = readFileSync(f, 'utf8');
    for (const [, name, value] of secrets) if (text.includes(value)) findings.push({ where: f, name: `value of .env ${name}`, value: mask(value) });
  }
}

console.log(`scanned ${files.length} tracked files, ${historyBlobs} blobs in git history and all commit messages`);
console.log(`.env git-ignored: ${envIgnored ? 'yes' : 'NO'}; .env tracked: ${files.includes('.env') ? 'YES' : 'no'}`);
if (findings.length) {
  for (const f of findings) console.log(`FOUND ${f.name} in ${f.where} ${f.value}`);
  console.log(`FAIL: ${findings.length} finding(s)`);
  process.exitCode = 1;
} else {
  console.log('PASS: no secrets found');
}
