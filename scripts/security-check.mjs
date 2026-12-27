// Security checks for every pull request and every merge to main (.github/workflows/checks.yml).
// Run locally with `npm run security`. Exits non-zero if anything fails.
//
// What it guards: nothing secret in the repository, nothing but the app in src/ (the folder the
// server publishes to everyone, collaborators included), and the app's defences against a
// collaborator's text running as code on someone else's screen (which could read the admin key
// from that browser).

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const failures = [];
const fail = (msg) => failures.push(msg);
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const read = (f) => readFileSync(f, 'utf8');
const isText = (f) => !/\.(png|jpe?g|gif|ico|webp|woff2?|ttf|otf|pdf|zip)$/i.test(f);

// 1. No secret files tracked.
const SECRET_FILES = [
  /(^|\/)\.env(\..*)?$/i,
  /(^|\/)\.dev\.vars$/i,
  /\.(pem|key|p12|pfx|keystore|jks)$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/i,
  /admin-key/i,
  /(^|\/)\.wrangler\//,
  /(^|\/)credentials?\.json$/i,
];
for (const f of files) if (SECRET_FILES.some((re) => re.test(f))) fail(`A secret-looking file is tracked: ${f}`);

// 2. No secret-looking values in tracked text files. The test suite's fake keys are allowed.
const ALLOWED_FAKES = new Set([
  'test-admin-key-0123456789',
  'test-session-secret-0123456789abcdef',
  'not-the-admin-key-at-all', // wrong keys the tests send on purpose
  'wrong-key-wrong-key-wrong',
]);
const SECRET_TEXT = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
  [/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/, 'a GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{40,}\b/, 'a GitHub token'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS access key'],
  [/\bxox[abpr]-[A-Za-z0-9-]{10,}/, 'a Slack token'],
  [/\b(ADMIN_KEY|SESSION_SECRET)\s*[=:]\s*['"]?([A-Za-z0-9_\-+/]{16,})/, 'a Scripto secret'],
  [/Bearer\s+([A-Za-z0-9_\-.]{24,})/, 'a bearer token'],
];
for (const f of files) {
  if (!isText(f) || f.startsWith('src/vendor/') || f.endsWith('package-lock.json')) continue;
  const lines = read(f).split('\n');
  lines.forEach((line, i) => {
    for (const [re, what] of SECRET_TEXT) {
      const m = line.match(re);
      if (m && !ALLOWED_FAKES.has(m[2] ?? m[1] ?? '')) fail(`${f}:${i + 1} looks like ${what}`);
    }
  });
}

// 3. src/ is published to everyone: only the app's own kinds of file, no dotfiles.
const SERVED_OK = /\.(html|js|mjs|css|png|svg|ico|webmanifest)$/;
for (const f of files.filter((f) => f.startsWith('src/'))) {
  if (/(^|\/)\./.test(f.slice(4))) fail(`A dotfile is in src/, which is published: ${f}`);
  else if (!SERVED_OK.test(f)) fail(`An unexpected kind of file is in src/, which is published: ${f}`);
}

// 4. Secrets go in `wrangler secret put`, never in wrangler.jsonc.
const wrangler = read('server/wrangler.jsonc').replace(/^\s*\/\/.*$/gm, '');
const vars = JSON.parse(wrangler).vars || {};
for (const name of Object.keys(vars)) {
  if (/KEY|SECRET|TOKEN|PASSWORD/i.test(name)) fail(`server/wrangler.jsonc sets ${name} as a plain variable: use \`wrangler secret put\``);
}

// 5. The page's Content Security Policy keeps scripts to the app's own files.
const csp = read('src/index.html').match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)?.[1];
if (!csp) fail('src/index.html has no Content-Security-Policy');
else {
  const script = csp.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src')) || '';
  if (!/'self'/.test(script)) fail(`The CSP's script-src isn't limited to 'self': ${script || '(missing)'}`);
  if (/unsafe-inline|unsafe-eval|\*|data:|https?:/.test(script)) fail(`The CSP allows scripts from elsewhere: ${script}`);
}

// 6. Text reaches the page as text. HTML from strings is allowed only in dom.js, for the
//    built-in icons and h()'s explicit `html` property.
const RISKY = /\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML\(|document\.write\(|\beval\(|new Function\(/;
for (const f of files.filter((f) => /^src\/js\/.*\.js$/.test(f))) {
  read(f).split('\n').forEach((line, i) => {
    if (RISKY.test(line) && f !== 'src/js/dom.js') fail(`${f}:${i + 1} builds HTML or code from a string: ${line.trim()}`);
  });
}
const hHtml = files
  .filter((f) => /^src\/js\/.*\.js$/.test(f))
  .flatMap((f) => read(f).split('\n').map((line, i) => [f, i + 1, line]))
  .filter(([, , line]) => /\bh\(\s*['"][a-z0-9]+['"]\s*,\s*\{[^}]*\bhtml\s*:/.test(line));
for (const [f, n, line] of hHtml) fail(`${f}:${n} passes a string to h() as HTML: ${line.trim()}`);

if (failures.length) {
  console.error(`Security check failed:\n${failures.map((m) => `  ✗ ${m}`).join('\n')}`);
  process.exit(1);
}
console.log(`Security check passed (${files.length} tracked files).`);
