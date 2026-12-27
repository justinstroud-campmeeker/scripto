// End-to-end test of shared scripts in two real browsers (Chromium via Playwright), against a
// local server started by this script. Not part of `npm test`: it needs Playwright and takes
// about a minute.
//
//   cd server && npm run e2e
//
// Needs server/.dev.vars (see server/README.md) and Playwright with Chromium
// (`npx playwright install chromium` if it isn't installed).

const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PORT = 8790;
const BASE = `http://127.0.0.1:${PORT}`;
const SERVER_DIR = path.join(__dirname, '..');
const ADMIN_KEY = fs.readFileSync(path.join(SERVER_DIR, '.dev.vars'), 'utf8').match(/^ADMIN_KEY=(.*)$/m)[1].trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const line = (n) => `.line-text >> nth=${n}`;
const step = (name) => console.log(`✓ ${name}`);

let server = null;
function startServer() {
  server = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1'], { cwd: SERVER_DIR, stdio: 'ignore', detached: true });
}
function stopServer() {
  if (server) {
    try {
      process.kill(-server.pid, 'SIGTERM');
    } catch {}
  }
  server = null;
}
async function waitForServer() {
  for (let i = 0; i < 90; i++) {
    try {
      if ((await fetch(`${BASE}/api/time`)).ok) return;
    } catch {}
    await sleep(1000);
  }
  throw new Error('The server did not start.');
}

const valueIs = (page, n, text, timeout = 10000) =>
  page.waitForFunction(([i, t]) => document.querySelectorAll('.line-text')[i]?.value === t, [n, text], { timeout });

async function commitLine(page, n, text) {
  await page.click(line(n));
  await page.fill(line(n), text);
  await page.press(line(n), 'Escape'); // leaving the field commits it
}

(async () => {
  startServer();
  await waitForServer();
  const browser = await chromium.launch();
  const errors = [];
  const open = async (who) => {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    return page;
  };
  const admin = await open('admin');
  const guest = await open('guest');

  try {
    // The admin sets up the key on this device and shares the sample project.
    await admin.goto(`${BASE}/?admin`);
    await admin.fill('.modal input[type=password]', ADMIN_KEY);
    await admin.click('.modal button[type=submit]');
    await admin.waitForSelector('.line-text');
    await admin.click('button[aria-label="Menu"]');
    await admin.click('.menu-item:has-text("Share Online…")');
    await admin.fill('.modal input[type=text] >> nth=0', 'Dana');
    const password = await admin.inputValue('.modal input.mono');
    await admin.click('.modal button[type=submit]');
    await admin.waitForSelector('.modal-head h2:has-text("Shared")', { timeout: 15000 });
    const url = (await admin.textContent('.share-value >> nth=0')).trim();
    assert.match(url, /\/s\/[A-Za-z0-9_-]{22}$/);
    await admin.keyboard.press('Escape');
    await admin.waitForSelector('.status-save.live');
    step('the admin shares a project and gets a link');

    // A collaborator opens the link: a wrong password is refused, the right one opens it.
    await guest.goto(url);
    await guest.fill('.modal input[type=text]', 'Gus');
    await guest.fill('.modal input[type=password]', 'not-the-password');
    await guest.click('.modal button[type=submit]');
    await guest.waitForSelector('.form-error:not(:empty)');
    await guest.fill('.modal input[type=password]', password);
    await guest.click('.modal button[type=submit]');
    await guest.waitForSelector('.status-save.live');
    await guest.waitForFunction(() => document.querySelector('.status-save').textContent.includes('Dana'));
    await admin.waitForFunction(() => document.querySelector('.status-save').textContent.includes('Gus'));
    step('the collaborator signs in, and each sees the other is here');

    await commitLine(admin, 1, 'Who microwaves a burrito for FORTY-SEVEN minutes?');
    await valueIs(guest, 1, 'Who microwaves a burrito for FORTY-SEVEN minutes?');
    step("a committed line reaches the other person");

    await guest.click(line(3));
    await guest.keyboard.press('End');
    await guest.keyboard.type(' A big one.');
    await sleep(800);
    assert.equal((await admin.inputValue(line(3))).includes('big one'), false);
    step('typing stays private until it is committed');

    await commitLine(admin, 3, "It's a fire hazard, Gus.");
    await guest.waitForSelector('.line-text.conflicted');
    assert.equal(await guest.inputValue(line(3)), "It's a fire hazard. A big one.");
    await guest.keyboard.press('Enter');
    await valueIs(admin, 3, "It's a fire hazard. A big one.");
    await guest.keyboard.press('Escape');
    step('someone commits the line you are typing: you keep your draft, and Enter makes yours win');

    await guest.click(line(4));
    await guest.keyboard.type(' (draft)');
    await commitLine(admin, 4, 'Everything worth doing is a fire hazard.');
    await guest.waitForSelector('.line-text.conflicted');
    await guest.keyboard.press('Escape');
    await valueIs(guest, 4, 'Everything worth doing is a fire hazard.');
    await sleep(500);
    assert.equal(await admin.inputValue(line(4)), 'Everything worth doing is a fire hazard.');
    step('Esc takes their version instead');

    await guest.click('[data-fkey="composer"]');
    await guest.keyboard.type('GUS takes a bite.');
    await guest.keyboard.press('Enter');
    await admin.waitForFunction(() => [...document.querySelectorAll('.line-text')].some((t) => t.value === 'GUS takes a bite.'));
    await admin.evaluate(() => document.activeElement?.blur());
    await admin.keyboard.press('Control+z');
    await valueIs(admin, 4, 'Everything worth doing is a fire hazard, Dana.');
    assert.ok((await admin.$$eval('.line-text', (x) => x.map((t) => t.value))).includes('GUS takes a bite.'));
    await valueIs(guest, 4, 'Everything worth doing is a fire hazard, Dana.');
    step("undo takes back only your own commit, for everyone");

    // The server goes away. Both keep working; the guest even reloads.
    stopServer();
    await guest.waitForSelector('.status-save.offline', { timeout: 20000 });
    await commitLine(guest, 0, 'GUS edited this offline.');
    await commitLine(admin, 5, 'DANA edited this offline.');
    await commitLine(guest, 2, 'Gus offline take.');
    await sleep(50);
    await commitLine(admin, 2, 'Dana offline take, committed last.');
    await guest.reload();
    await guest.waitForSelector('.line-text');
    assert.equal(await guest.inputValue(line(0)), 'GUS edited this offline.');
    step('offline: editing goes on, and a reload opens this browser’s copy');

    startServer();
    await waitForServer();
    await valueIs(admin, 0, 'GUS edited this offline.', 60000);
    await valueIs(guest, 5, 'DANA edited this offline.', 60000);
    await sleep(1500);
    const a = await admin.$$eval('.line-text', (x) => x.map((t) => t.value));
    const g = await guest.$$eval('.line-text', (x) => x.map((t) => t.value));
    assert.deepEqual(a, g);
    assert.equal(a[2], 'Dana offline take, committed last.');
    step('back online: both copies match, and the later commit wins');

    assert.deepEqual(errors, []);
    console.log('\nAll end-to-end checks passed.');
  } finally {
    await browser.close();
    stopServer();
  }
})().catch((err) => {
  console.error(`✗ ${err.message}`);
  stopServer();
  process.exit(1);
});
