/**
 * The home server going away the way it really does on a phone (spec: "offline-first, for real").
 *
 * Playwright's offline mode (offline.e2e.mjs) makes every request fail at once. A PC that is switched off,
 * or a phone on another network, is different: the connection is not refused, it just never answers.
 * This test puts a small TCP proxy between the browser and a THROWAWAY server and switches it between:
 *
 *   up     requests pass through
 *   down   connections are refused (server stopped, PC on)
 *   hang   connections are accepted and never answered (PC off, other network, firewall dropping packets)
 *   502    every request gets "502 Bad Gateway" (Caddy running, the app behind it stopped or crashed)
 *
 * and uses a persistent browser profile, closed and relaunched, for "app closed" and "browser/phone restart".
 *
 *   E2E_SERVER_PORT    the throwaway server (default 4100)
 *   E2E_PROXY_PORT     where the browser connects (default 4200; http://localhost is a secure context)
 *   E2E_DATABASE_FILE  that server's SQLite file (required, read only, to check for duplicates)
 *   E2E_CHANNEL        optional, e.g. msedge
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';

const SERVER_PORT = Number(process.env.E2E_SERVER_PORT ?? 4100);
const PROXY_PORT = Number(process.env.E2E_PROXY_PORT ?? 4200);
const BASE = `http://localhost:${PROXY_PORT}`;
const DB_FILE = process.env.E2E_DATABASE_FILE;
if (!DB_FILE || !fs.existsSync(DB_FILE)) throw new Error('Set E2E_DATABASE_FILE to the throwaway database the test server uses.');
if (/(^|[\\/])(dev|workouts)\.db$/i.test(DB_FILE)) throw new Error('Refusing to run against a real database file.');

// ------------------------------------------------------------------ reporting

const results = [];
let group = '';
const check = (name, ok, extra = '') => {
  results.push({ group, name, ok: !!ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${group}] ${name}${extra ? `  (${extra})` : ''}`);
};
async function section(name, fn) {
  group = name;
  try {
    await fn();
  } catch (err) {
    if (process.env.E2E_DEBUG_DIR && page) {
      const text = await page.evaluate(() => `${location.pathname} | ${document.body.innerText.slice(0, 300).replace(/\s+/g, ' ')}`).catch((e) => String(e));
      console.log(`  page: ${text}`);
      await page.screenshot({ path: path.join(process.env.E2E_DEBUG_DIR, `${name.slice(0, 2)}.png`) }).catch(() => undefined);
    }
    check('section finished without an exception', false, String(err?.stack ?? err).split('\n').slice(0, 4).join(' | '));
  }
}

// ------------------------------------------------------------------ the switchable "network"

let mode = 'up';
const piped = new Set();
const held = new Set();
const proxy = net.createServer((client) => {
  client.on('error', () => undefined);
  if (mode === 'down') return client.resetAndDestroy();
  if (mode === '502') {
    client.once('data', () => client.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'));
    return;
  }
  if (mode === 'hang') {
    held.add(client);
    client.on('close', () => held.delete(client));
    return;
  }
  const upstream = net.connect(SERVER_PORT, '127.0.0.1');
  upstream.on('error', () => client.destroy());
  const pair = { client, upstream };
  piped.add(pair);
  const drop = () => {
    piped.delete(pair);
    client.destroy();
    upstream.destroy();
  };
  client.on('close', drop);
  upstream.on('close', drop);
  client.pipe(upstream);
  upstream.pipe(client);
});
await new Promise((resolve) => proxy.listen(PROXY_PORT, 'localhost', resolve));

/** Switches the network. Open keep-alive connections die with it, as they do when Wi-Fi changes. */
function setMode(next) {
  mode = next;
  if (next !== 'up') for (const { client, upstream } of [...piped]) (client.resetAndDestroy(), upstream.destroy());
  if (next !== 'hang') for (const s of [...held]) s.resetAndDestroy();
}

// ------------------------------------------------------------------ helpers

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-unreachable-'));
const pageErrors = [];
let ctx;
let page;

/** Starts "the browser" on the same profile: what survives this is what survives closing the app or a reboot. */
async function launch() {
  ctx = await chromium.launchPersistentContext(profileDir, {
    ...(process.env.E2E_CHANNEL ? { channel: process.env.E2E_CHANNEL } : {}),
    viewport: { width: 412, height: 915 },
    locale: 'en-US',
    timezoneId: 'Asia/Riyadh',
  });
  page = ctx.pages()[0] ?? (await ctx.newPage());
  page.on('pageerror', (e) => pageErrors.push(e.message));
}

const status = () => page.locator('[data-sync-status]').getAttribute('data-sync-status');
async function waitStatus(wanted, timeout = 20_000) {
  const list = Array.isArray(wanted) ? wanted : [wanted];
  await page.waitForFunction((w) => w.includes(document.querySelector('[data-sync-status]')?.getAttribute('data-sync-status')), list, { timeout });
}
const pendingCount = async () => Number(await page.locator('[data-sync-status]').getAttribute('data-pending'));
const logButton = (exercise) => page.getByRole('button', { name: new RegExp(`Log reps: ${exercise}`) });

/** Opens a page and measures how long until the user can act on it. */
async function open(pathname, ready) {
  const t0 = Date.now();
  await page.goto(`${BASE}${pathname}`, { waitUntil: 'commit', timeout: 30_000 });
  await ready().waitFor({ timeout: 30_000 });
  return Date.now() - t0;
}

async function logReps(exercise, reps) {
  await logButton(exercise).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByLabel('Reps completed').fill(String(reps));
  await dialog.getByRole('button', { name: 'Save progress' }).click();
  await page.getByText(`${reps} reps saved for ${exercise}.`).first().waitFor({ timeout: 10_000 });
  await dialog.waitFor({ state: 'detached' }).catch(() => undefined);
}

async function completedToday(exercise) {
  // The Wave row (§8): the count sits just above "of N target", next to the "+ Log" button.
  const lines = (await page.locator('li').filter({ has: logButton(exercise) }).innerText()).split('\n').map((s) => s.trim()).filter(Boolean);
  return Number(lines[lines.findIndex((l) => /^of [\d,]+ target$/.test(l)) - 1]);
}

/** Server truth, straight from the throwaway database (works whatever the proxy is doing). */
function serverRows(userId) {
  const db = new DatabaseSync(DB_FILE, { readOnly: true });
  try {
    return db.prepare('SELECT id, reps, clientRequestId FROM RepLog WHERE userId = ? ORDER BY createdAt').all(userId);
  } finally {
    db.close();
  }
}
const sum = (rows) => rows.reduce((a, r) => a + r.reps, 0);

/** "The app came back to the foreground." */
const resume = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

const OPEN_LIMIT_MS = 5_000;
let user;
let expected = 0;

// ================================================================== H1. First visit while connected

await launch();

await section('H1. First visit online', async () => {
  const username = `unreach_${Date.now().toString(36)}`;
  const r = await ctx.request.post(`${BASE}/api/auth/register`, {
    data: { username, email: `${username}@example.com`, password: 'pw', confirmPassword: 'pw', timezone: 'Asia/Riyadh' },
  });
  if (!r.ok()) throw new Error(`register failed: ${r.status()} ${await r.text()}`);
  user = (await r.json()).user;
  await open('/dashboard', () => logButton('Push-ups'));
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 20_000 }).catch(async () => {
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 20_000 });
  });
  check('service worker controls the page', await page.evaluate(() => !!navigator.serviceWorker.controller));
  await waitStatus('synced', 30_000);
  await logReps('Push-ups', 3);
  expected += 3;
  await waitStatus('synced', 30_000);
  check('online log reached the server', sum(serverRows(user.id)) === expected, `server ${sum(serverRows(user.id))}`);
});

// ================================================================== H2. PC off / other network: requests hang

await section('H2. Server not answering (PC off, other network)', async () => {
  setMode('hang');
  const ms = await open('/dashboard', () => logButton('Push-ups'));
  check(`dashboard usable in under ${OPEN_LIMIT_MS / 1000} s while the server hangs`, ms < OPEN_LIMIT_MS, `${ms} ms`);
  check('last synced figures shown', (await completedToday('Push-ups')) === 3);
  await waitStatus('offline', 15_000);
  check('status says offline (not stuck on connecting)', (await status()) === 'offline');
  const notice = page.getByText('You are offline or the home server');
  check('offline notice shown', await notice.first().isVisible());
  check('notice says the figures are as of the last sync', await page.getByText(/as of the last sync/).first().isVisible());
  await logReps('Push-ups', 4);
  expected += 4;
  check('rep logged locally while unreachable', (await completedToday('Push-ups')) === 7);
  check('one change waiting to sync', (await pendingCount()) === 1);
  const pms = await open('/profile', () => page.getByRole('heading', { name: /Progress,\s*so far/ }));
  await page.waitForFunction(() => document.querySelectorAll('.animate-pulse').length === 0, null, { timeout: 5_000 });
  check(`progress page fully shown in under ${OPEN_LIMIT_MS / 1000} s`, pms < OPEN_LIMIT_MS, `${pms} ms`);
  check('nothing reached the server', sum(serverRows(user.id)) === 3);
});

// ================================================================== H3. App closed and reopened, still unreachable

await section('H3. Browser restart while unreachable', async () => {
  await ctx.close();
  await launch();
  const ms = await open('/dashboard', () => logButton('Push-ups'));
  check(`reopened app usable in under ${OPEN_LIMIT_MS / 1000} s`, ms < OPEN_LIMIT_MS, `${ms} ms`);
  check('offline entry still there after restart', (await completedToday('Push-ups')) === 7);
  await waitStatus('offline', 15_000);
  check('queued change survived the restart', (await pendingCount()) === 1);
});

// ================================================================== H4. Server stopped: connections refused

await section('H4. Server stopped (connection refused)', async () => {
  setMode('down');
  const ms = await open('/dashboard', () => logButton('Push-ups'));
  check(`dashboard usable in under ${OPEN_LIMIT_MS / 1000} s with the server stopped`, ms < OPEN_LIMIT_MS, `${ms} ms`);
  await waitStatus('offline', 15_000);
  await logReps('Sit-ups', 5);
  expected += 5;
  check('two changes waiting', (await pendingCount()) === 2);
});

// ================================================================== H4b. Proxy up, app behind it down

await section('H4b. Caddy answering 502 (app stopped behind it)', async () => {
  setMode('502');
  const ms = await open('/dashboard', () => logButton('Push-ups'));
  check(`dashboard usable in under ${OPEN_LIMIT_MS / 1000} s on 502`, ms < OPEN_LIMIT_MS, `${ms} ms`);
  await page.waitForTimeout(1_500);
  check('still signed in (a 502 is not a sign-out)', page.url().endsWith('/dashboard') && (await logButton('Push-ups').isVisible()));
  await waitStatus('offline', 15_000);
  check('queued changes kept', (await pendingCount()) === 2);
});

// ================================================================== H5. Server back: sync on resume

await section('H5. Server back: syncs by itself', async () => {
  setMode('up');
  await resume();
  await waitStatus('synced', 30_000);
  const rows = serverRows(user.id);
  check('all offline entries reached the server', sum(rows) === expected, `server ${sum(rows)}, expected ${expected}`);
  check('no duplicates (3 entries)', rows.length === 3, `${rows.length} rows`);
  check('nothing left in the queue', (await pendingCount()) === 0);
  check('status synced', (await status()) === 'synced');
});

// ================================================================== H6. Connection lost mid-send

await section('H6. Server saves, then the answer never arrives', async () => {
  let sent = 0;
  await page.route('**/api/sync/push', async (route) => {
    sent++;
    // The server receives and applies it; the phone never hears back (Wi-Fi dropped at that moment).
    await route.fetch();
  });
  await logReps('Push-ups', 6);
  expected += 6;
  for (let i = 0; i < 100 && sent === 0; i++) await page.waitForTimeout(100);
  const t0 = Date.now();
  await page.waitForFunction(() => document.querySelector('[data-sync-status]')?.getAttribute('data-sync-status') !== 'syncing', null, {
    timeout: 40_000,
  });
  const waited = Date.now() - t0;
  check('push was sent, then given up on instead of hanging', sent >= 1 && waited < 30_000, `${sent} sent, gave up after ${waited} ms, status ${await status()}`);
  check('server applied it once', sum(serverRows(user.id)) === expected);
  check('the change is still queued on the device', (await pendingCount()) === 1);
  await page.unroute('**/api/sync/push');
  await page.getByRole('button', { name: /Sync status/ }).click();
  await page.getByRole('button', { name: 'Sync now' }).click();
  await waitStatus('synced', 30_000);
  await page.keyboard.press('Escape');
  const rows = serverRows(user.id);
  check('resend did not duplicate it', sum(rows) === expected && rows.length === 4, `${rows.length} rows, ${sum(rows)} reps`);
});

// ================================================================== H7. Flapping network, then automatic recovery

await section('H7. Repeated disconnects, automatic recovery', async () => {
  const flips = ['hang', 'up', 'down', 'up', 'hang'];
  const before = await completedToday('Push-ups');
  let reps = 1;
  for (const m of flips) {
    setMode(m);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await logReps('Push-ups', reps);
    expected += reps;
    reps++;
    await page.waitForTimeout(700);
  }
  // Last state: hanging. Restore the server and do nothing: the engine's own retry must find it.
  setMode('up');
  await waitStatus('synced', 120_000);
  const rows = serverRows(user.id);
  check('every entry arrived exactly once', sum(rows) === expected && rows.length === 4 + flips.length, `${rows.length} rows, ${sum(rows)}/${expected} reps`);
  const ids = rows.map((r) => r.clientRequestId).filter(Boolean);
  check('no repeated request ids', new Set(ids).size === ids.length);
  check('the device shows the same total', (await completedToday('Push-ups')) === before + 15);
});

// ================================================================== done

await ctx.close().catch(() => undefined);
proxy.close();
fs.rmSync(profileDir, { recursive: true, force: true });
group = 'page errors';
check('no uncaught errors in the page', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
