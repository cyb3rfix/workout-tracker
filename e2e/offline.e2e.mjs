/**
 * Offline-first end-to-end check (spec section 16, groups A–G) in real Chromium, against a real server.
 *
 * Needs a THROWAWAY server with a FRESH database seeded with `--with-exercises` (never the real data):
 * this test edits that database directly to backdate accounts, and creates/deletes accounts in it.
 *
 *   E2E_BASE_URL       default http://localhost:4100 (localhost counts as a secure context, so the
 *                      service worker runs exactly as it would over HTTPS)
 *   E2E_DATABASE_FILE  the SQLite file that server uses (required)
 *   E2E_ADMIN_USER / E2E_ADMIN_PASSWORD   the seeded admin (default: read from server/.env)
 *   E2E_CHANNEL        optional, e.g. msedge (an installed browser; default: Playwright Chromium)
 *   E2E_SW_FILE        client/dist/sw.js (default), touched once to simulate a new app version
 *
 * See docs/reference/offline-sync.md → "Testing".
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:4100';
const DB_FILE = process.env.E2E_DATABASE_FILE;
const SW_FILE = process.env.E2E_SW_FILE ?? path.join(ROOT, 'client', 'dist', 'sw.js');
if (!DB_FILE || !fs.existsSync(DB_FILE)) throw new Error('Set E2E_DATABASE_FILE to the throwaway database the test server uses.');
if (/(^|[\\/])(dev|workouts)\.db$/i.test(DB_FILE)) throw new Error('Refusing to run against a real database file.');

function envFile() {
  const out = {};
  try {
    for (const line of fs.readFileSync(path.join(ROOT, 'server', '.env'), 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_]+)\s*=\s*"?(.*?)"?\s*$/);
      if (m) out[m[1]] = m[2];
    }
  } catch {
    /* no .env */
  }
  return out;
}
const env = envFile();
const ADMIN_USER = process.env.E2E_ADMIN_USER ?? env.SEED_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? env.SEED_ADMIN_PASSWORD ?? 'admin';

// ------------------------------------------------------------------ reporting

const results = [];
let group = '';
const check = (name, ok, extra = '') => {
  results.push({ group, name, ok: !!ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${group}] ${name}${extra && !ok ? `  — ${extra}` : ''}`);
};
async function section(name, fn) {
  group = name;
  try {
    await fn();
  } catch (err) {
    check('section finished without an exception', false, String(err?.stack ?? err).split('\n').slice(0, 4).join(' | '));
  }
}

// ------------------------------------------------------------------ helpers

// E2E_CHANNEL=msedge runs the same checks in the installed Microsoft Edge.
const browser = await chromium.launch(process.env.E2E_CHANNEL ? { channel: process.env.E2E_CHANNEL } : {});
const pageErrors = [];
const id = Date.now().toString(36);
let n = 0;

const day = (offset = 0, tz = 'Asia/Riyadh') => {
  const d = new Date(Date.now() + offset * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
};

/** A browser profile = one device. */
async function device(name, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, locale: 'en-US', timezoneId: 'Asia/Riyadh', ...opts });
  const page = await ctx.newPage();
  watch(page, name);
  return { ctx, page, name };
}
function watch(page, tag) {
  page.on('pageerror', (e) => pageErrors.push(`[${tag}] ${e.message}`));
}

async function register(ctx, { backdateDays = 0 } = {}) {
  const username = `off_${id}_${++n}`;
  const r = await ctx.request.post(`${BASE}/api/auth/register`, {
    data: { username, email: `${username}@example.com`, password: 'pw', confirmPassword: 'pw', timezone: 'Asia/Riyadh' },
  });
  if (!r.ok()) throw new Error(`register failed: ${r.status()} ${await r.text()}`);
  const { user } = await r.json();
  if (backdateDays) {
    const db = new DatabaseSync(DB_FILE);
    db.prepare('UPDATE User SET createdAt = createdAt - ? WHERE id = ?').run(backdateDays * 86_400_000, user.id);
    db.close();
  }
  return { ...user, username, password: 'pw' };
}

/** Server truth, read with the device's own session (never through the page, so it works while the page is offline). */
async function serverLogs(ctx) {
  const r = await ctx.request.get(`${BASE}/api/logs?page=1&pageSize=100`);
  if (!r.ok()) throw new Error(`GET /logs ${r.status()}`);
  return (await r.json()).items;
}
async function serverDashboard(ctx) {
  return (await ctx.request.get(`${BASE}/api/dashboard`)).json();
}

let adminCtx;
async function admin() {
  if (adminCtx) return adminCtx;
  adminCtx = await browser.newContext();
  const r = await adminCtx.request.post(`${BASE}/api/auth/login`, { data: { username: ADMIN_USER, password: ADMIN_PASSWORD, portal: 'admin' } });
  if (!r.ok()) throw new Error(`admin login failed (${r.status()}). Set E2E_ADMIN_USER / E2E_ADMIN_PASSWORD.`);
  return adminCtx;
}
async function exerciseId(name) {
  const r = await (await admin()).request.get(`${BASE}/api/admin/exercises?pageSize=100`);
  const body = await r.json();
  const list = body.items ?? body.exercises ?? body;
  return list.find((e) => e.name === name)?.id;
}

const status = (page) => page.locator('[data-sync-status]').getAttribute('data-sync-status');
async function waitStatus(page, wanted, timeout = 20_000) {
  const list = Array.isArray(wanted) ? wanted : [wanted];
  await page.waitForFunction((w) => w.includes(document.querySelector('[data-sync-status]')?.getAttribute('data-sync-status')), list, { timeout });
}
const pendingCount = async (page) => Number(await page.locator('[data-sync-status]').getAttribute('data-pending'));

async function openDashboard(page) {
  await page.goto(`${BASE}/dashboard`);
  await page.getByRole('button', { name: /Log reps: Push-ups/ }).waitFor({ timeout: 20_000 });
}

/** Logs reps from the dashboard card, the way a user does. */
async function logReps(page, exercise, reps) {
  await page.getByRole('button', { name: new RegExp(`Log reps: ${exercise}`) }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByLabel('Reps completed').fill(String(reps));
  await dialog.getByRole('button', { name: 'Save progress' }).click();
  await page.getByText(`${reps} reps saved for ${exercise}.`).first().waitFor();
  await dialog.waitFor({ state: 'detached' }).catch(() => undefined);
}

async function completedOn(page, exercise) {
  // The Wave row (§8): the count sits just above "of N target", next to the "+ Log" button.
  const row = page.locator('li').filter({ has: page.getByRole('button', { name: new RegExp(`Log reps: ${exercise}`) }) });
  const lines = (await row.innerText()).split('\n').map((s) => s.trim()).filter(Boolean);
  return Number(lines[lines.findIndex((l) => /^of [\d,]+ target$/.test(l)) - 1]);
}

async function goOffline(d) {
  await d.ctx.setOffline(true);
  await waitStatus(d.page, 'offline').catch(async () => {
    // The engine notices on the next probe; nudge it with the retry button's code path.
    await d.page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await waitStatus(d.page, 'offline');
  });
}
async function goOnline(d) {
  await d.ctx.setOffline(false);
  await waitStatus(d.page, 'synced', 30_000);
}

async function userDatabases(page) {
  return page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name).filter((x) => x?.startsWith('wt-user-')));
}

// ================================================================== A. PWA

const A = await device('A');
let userA;
await section('A. PWA', async () => {
  const { page, ctx } = A;
  userA = await register(ctx);
  await openDashboard(page);

  const manifest = await page.evaluate(() => document.querySelector('link[rel=manifest]')?.getAttribute('href'));
  const mf = await (await ctx.request.get(`${BASE}${manifest}`)).json();
  check('manifest linked, standalone, 192+512 and maskable icons', mf.display === 'standalone' && mf.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable') && mf.icons.some((i) => i.sizes === '192x192'));

  const sw = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return { active: !!reg.active, scope: reg.scope };
  });
  check('service worker installed and active', sw.active, JSON.stringify(sw));
  await page.reload();
  await page.getByRole('button', { name: /Log reps: Push-ups/ }).waitFor();
  check('page is controlled by the service worker after reload', await page.evaluate(() => !!navigator.serviceWorker.controller));

  const cached = await page.evaluate(async () => {
    const keys = await caches.keys();
    const urls = [];
    for (const k of keys) for (const r of await (await caches.open(k)).keys()) urls.push(new URL(r.url).pathname);
    return urls;
  });
  check('app shell precached (index.html, offline.html, JS/CSS bundles)', cached.includes('/index.html') && cached.includes('/offline.html') && cached.some((u) => /\/assets\/index-.*\.js$/.test(u)) && cached.some((u) => u.endsWith('.css')));
  check('no API response in Cache Storage', !cached.some((u) => u.startsWith('/api/')), cached.filter((u) => u.startsWith('/api/')).join(','));

  await waitStatus(page, 'synced');
  const dbs = await userDatabases(page);
  check('local database created for this account only', dbs.length === 1 && dbs[0] === `wt-user-${userA.id}`, dbs.join(','));
  check('core data not in localStorage', await page.evaluate(() => !Object.keys(localStorage).some((k) => /log|queue|exercise/i.test(k))));

  await logReps(page, 'Push-ups', 5);
  await waitStatus(page, 'synced');

  // Reopen with no connection at all: a full navigation, answered by the service worker + IndexedDB.
  await ctx.setOffline(true);
  await page.goto(`${BASE}/dashboard`);
  await page.getByRole('button', { name: /Log reps: Push-ups/ }).waitFor({ timeout: 15_000 });
  check('dashboard opens offline after a full reload', (await completedOn(page, 'Push-ups')) === 5);
  await waitStatus(page, 'offline');
  check('status indicator says Offline', (await status(page)) === 'offline');
  check('offline notice shown', await page.getByText('You are offline or the home server').first().isVisible());

  await page.goto(`${BASE}/profile`);
  await page.getByText('Total reps').first().waitFor({ timeout: 15_000 });
  const profile = await page.locator('main').innerText();
  check('profile/statistics open offline (from local data)', /Total reps\s*\n\s*5\b/.test(profile), profile.slice(0, 200).replace(/\n/g, ' | '));
  await page.goto(`${BASE}/some/unknown/page`);
  check('any app URL opens offline (navigation fallback)', (await page.locator('body').innerText()).length > 0 && !(await page.getByText('ERR_INTERNET_DISCONNECTED').count()));

  // Service-worker update while changes are waiting: the queue must survive the switch.
  await page.goto(`${BASE}/dashboard`);
  await page.getByRole('button', { name: /Log reps: Push-ups/ }).waitFor();
  await logReps(page, 'Push-ups', 3);
  const before = await pendingCount(page);
  await ctx.setOffline(false);
  // Keep the change unsent while the update happens: hold every push.
  await page.route('**/api/sync/push', (route) => route.fulfill({ status: 503, body: '{"error":{"code":"TEMPORARY"}}', contentType: 'application/json' }));
  const original = fs.readFileSync(SW_FILE, 'utf8');
  fs.writeFileSync(SW_FILE, original.replace(/const VERSION = "([^"]+)"/, (_m, v) => `const VERSION = "${v}-e2e"`));
  try {
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.update());
    const prompt = page.getByRole('button', { name: 'Update now' });
    await prompt.waitFor({ timeout: 20_000 });
    check('new version offered (not forced)', true);
    await Promise.all([page.waitForEvent('load', { timeout: 20_000 }), prompt.click()]);
    await page.getByRole('button', { name: /Log reps: Push-ups/ }).waitFor();
    const version = await page.evaluate(async () => {
      const keys = await caches.keys();
      return keys.join(',');
    });
    check('updated to the new version, old cache removed', version.includes('-e2e') && version.split(',').length === 1, version);
    await page.waitForTimeout(1000);
    check('queued change survived the update', (await pendingCount(page)) === before && before === 1, `before=${before} after=${await pendingCount(page)}`);
  } finally {
    fs.writeFileSync(SW_FILE, original);
    await page.unroute('**/api/sync/push');
  }
  await page.getByRole('button', { name: /Sync status/ }).click();
  await page.locator('dialog[open]').getByRole('button', { name: 'Sync now' }).click();
  await waitStatus(page, 'synced', 30_000);
  await page.keyboard.press('Escape');
  check('after the update the change synced (8 on the server)', (await serverLogs(ctx)).reduce((s, l) => s + l.reps, 0) === 8);

  // IndexedDB unavailable (e.g. a locked-down private mode): the app keeps working online, and says so.
  const noIdb = await device('A-noidb');
  await noIdb.ctx.addInitScript(() => {
    const broken = { open: () => { throw new DOMException('blocked', 'SecurityError'); }, databases: async () => [], deleteDatabase: () => ({}) };
    Object.defineProperty(window, 'indexedDB', { get: () => broken });
  });
  await noIdb.ctx.request.post(`${BASE}/api/auth/login`, { data: { username: userA.username, password: userA.password } });
  await noIdb.page.goto(`${BASE}/dashboard`);
  await noIdb.page.getByRole('button', { name: /Log reps: Push-ups/ }).waitFor();
  check('IndexedDB failure: app still works online from the server', (await completedOn(noIdb.page, 'Push-ups')) === 8);
  check('IndexedDB failure: user is told offline use is unavailable', await noIdb.page.getByText(/does not allow the app to store data/).first().isVisible().catch(() => false));
  await noIdb.ctx.close();
});

// ================================================================== B. Offline workouts

await section('B. Offline workouts', async () => {
  const d = await device('B');
  const u = await register(d.ctx);
  await openDashboard(d.page);
  await logReps(d.page, 'Push-ups', 10); // 1. online
  await waitStatus(d.page, 'synced');
  await goOffline(d); // 2.
  await logReps(d.page, 'Push-ups', 7); // 3. several entries
  await logReps(d.page, 'Push-ups', 4);
  await logReps(d.page, 'Squats', 12);
  check('entries shown immediately, marked as waiting', (await completedOn(d.page, 'Push-ups')) === 21 && (await pendingCount(d.page)) === 3);
  check('the toast says it is saved on this device', await d.page.getByText(/Saved on this device/).first().isVisible().catch(() => false));
  await d.page.close(); // 4. close the app completely
  d.page = await d.ctx.newPage();
  watch(d.page, 'B2');
  await openDashboard(d.page); // 5. reopen offline
  check('entries still there after reopening offline', (await completedOn(d.page, 'Push-ups')) === 21 && (await completedOn(d.page, 'Squats')) === 12); // 6.
  check('still 3 waiting to sync', (await pendingCount(d.page)) === 3);
  check('server has not seen them yet', (await serverLogs(d.ctx)).length === 1);
  await goOnline(d); // 7.
  const logs = await serverLogs(d.ctx);
  check('all entries synced', logs.length === 4 && logs.reduce((s, l) => s + l.reps, 0) === 33, `n=${logs.length}`); // 8.
  check('no duplicates', new Set(logs.map((l) => l.id)).size === logs.length); // 9.
  const dash = await serverDashboard(d.ctx);
  const local = { push: await completedOn(d.page, 'Push-ups'), squats: await completedOn(d.page, 'Squats') };
  const remote = Object.fromEntries(dash.exercises.map((e) => [e.name, e.completed]));
  check('local figures equal the server figures', local.push === remote['Push-ups'] && local.squats === remote.Squats, JSON.stringify({ local, remote }));
  await d.ctx.close();
  void u;
});

// ================================================================== C. Duplicates and dropped connections

await section('C. Repeats and interrupted connections', async () => {
  const d = await device('C');
  await register(d.ctx);
  await openDashboard(d.page);
  await waitStatus(d.page, 'synced');

  // Response lost after the server saved it: the client retries, the server answers from its record.
  let dropped = 0;
  await d.page.route('**/api/sync/push', async (route) => {
    if (dropped++ === 0) {
      await route.fetch(); // reaches the server and is applied …
      await route.abort('connectionreset'); // … but the answer never arrives
    } else await route.continue();
  });
  await logReps(d.page, 'Push-ups', 6);
  await d.page.getByRole('button', { name: /Sync status/ }).click();
  await d.page.waitForTimeout(1500);
  await d.page.locator('dialog[open]').getByRole('button', { name: 'Sync now' }).click();
  await waitStatus(d.page, 'synced', 30_000);
  await d.page.keyboard.press('Escape');
  await d.page.unroute('**/api/sync/push');
  let logs = await serverLogs(d.ctx);
  check('dropped response: retried and stored exactly once', dropped >= 2 && logs.length === 1 && logs[0].reps === 6, `attempts=${dropped} n=${logs.length}`);

  // The same operation sent twice in one request and again later.
  const op = { operationId: crypto.randomUUID(), type: 'log.create', entityId: crypto.randomUUID(), generation: 0, payload: { exerciseId: await exerciseId('Squats'), date: day(), reps: 9, note: null } };
  const twice = await d.ctx.request.post(`${BASE}/api/sync/push`, { data: { operations: [op] } });
  const again = await d.ctx.request.post(`${BASE}/api/sync/push`, { data: { operations: [op] } });
  const r1 = (await twice.json()).results?.[0];
  const r2 = (await again.json()).results?.[0];
  logs = await serverLogs(d.ctx);
  check('same operation twice: one entry, same answer', r1?.status === 'applied' && r2?.status === 'applied' && r2?.log?.id === r1?.log?.id && logs.length === 2, JSON.stringify({ r1: r1?.status, r2: r2?.status, n: logs.length }));

  // App closed in the middle of a sync: the request reached the server, the app never heard back.
  await d.page.route('**/api/sync/push', async (route) => {
    await route.fetch();
    await new Promise(() => undefined); // hangs until the page is gone
  });
  await logReps(d.page, 'Pull-ups', 3);
  await d.page.waitForTimeout(1500);
  await d.page.close().catch(() => undefined);
  d.page = await d.ctx.newPage();
  watch(d.page, 'C2');
  await openDashboard(d.page);
  await waitStatus(d.page, 'synced', 30_000);
  logs = await serverLogs(d.ctx);
  check('app restarted mid-sync: resent and still stored once', logs.filter((l) => l.exerciseName === 'Pull-ups').length === 1 && logs.length === 3, `n=${logs.length}`);

  // Temporary failures: kept, retried with backoff, never dropped.
  let fails = 0;
  await d.page.route('**/api/sync/push', (route) => (fails++ < 2 ? route.fulfill({ status: 503, body: '{}', contentType: 'application/json' }) : route.continue()));
  await logReps(d.page, 'Squats', 2);
  await logReps(d.page, 'Push-ups', 2);
  await logReps(d.page, 'Sit-ups', 2);
  await waitStatus(d.page, 'synced', 60_000);
  await d.page.unroute('**/api/sync/push');
  logs = await serverLogs(d.ctx);
  check('several pending after temporary failures: all delivered once', fails >= 2 && logs.length === 6, `fails=${fails} n=${logs.length}`);

  // One refused, the others go through.
  const plank = await (await admin()).request.post(`${BASE}/api/admin/exercises`, { data: { name: `Plank ${id}`, dailyTarget: 3 } });
  const plankId = (await plank.json()).exercise.id;
  await d.page.reload();
  await waitStatus(d.page, 'synced');
  await goOffline(d);
  await logReps(d.page, `Plank ${id}`, 1);
  await logReps(d.page, 'Push-ups', 11);
  await (await admin()).request.patch(`${BASE}/api/admin/exercises/${plankId}`, { data: { status: 'ARCHIVED' } });
  await d.ctx.setOffline(false);
  await waitStatus(d.page, ['error', 'synced'], 30_000);
  await d.page.waitForTimeout(1500);
  logs = await serverLogs(d.ctx);
  check('one operation refused, the other applied', logs.some((l) => l.reps === 11) && !logs.some((l) => l.exerciseId === plankId), `n=${logs.length}`);
  await d.page.locator('[data-sync-status]').click();
  const issue = d.page.getByTestId('sync-issue');
  check('the refused one is shown with its reason, not dropped', (await issue.count()) === 1 && /available on that day/i.test(await issue.innerText()), await issue.innerText().catch(() => ''));
  await issue.getByRole('button', { name: 'Discard my change' }).click();
  await d.page.keyboard.press('Escape');
  await waitStatus(d.page, 'synced');
  check('after discarding, nothing is left pending', (await pendingCount(d.page)) === 0);
  await d.ctx.close();
});

// ================================================================== D. Concurrency and conflicts

await section('D. Two devices and conflicts', async () => {
  const one = await device('D1');
  const u = await register(one.ctx);
  const two = await device('D2');
  await two.ctx.request.post(`${BASE}/api/auth/login`, { data: { username: u.username, password: u.password } });
  await openDashboard(one.page);
  await openDashboard(two.page);
  await waitStatus(one.page, 'synced');
  await waitStatus(two.page, 'synced');

  // Both devices log offline at the same time: both entries are kept (never merged).
  await goOffline(one);
  await goOffline(two);
  await logReps(one.page, 'Push-ups', 5);
  await logReps(two.page, 'Push-ups', 5);
  await goOnline(one);
  await goOnline(two);
  let logs = await serverLogs(one.ctx);
  check('same exercise logged on two devices: two separate entries', logs.length === 2 && logs.every((l) => l.reps === 5));
  await one.page.reload();
  await waitStatus(one.page, 'synced');
  check('first device sees both after sync', (await completedOn(one.page, 'Push-ups')) === 10);

  // Admin changes a target while the device is offline.
  const pushId = await exerciseId('Push-ups');
  await goOffline(one);
  await logReps(one.page, 'Push-ups', 1);
  await (await admin()).request.patch(`${BASE}/api/admin/exercises/${pushId}`, { data: { dailyTarget: 33 } });
  await goOnline(one);
  const dash = await serverDashboard(one.ctx);
  await one.page.reload();
  await waitStatus(one.page, 'synced');
  const card = await one.page.locator('li').filter({ has: one.page.getByRole('button', { name: /Log reps: Push-ups/ }) }).innerText();
  check('target changed meanwhile: entry kept, new target shown after sync', dash.exercises.find((e) => e.name === 'Push-ups').dailyTarget === 33 && card.includes('33') && (await completedOn(one.page, 'Push-ups')) === 11, card.replace(/\n/g, ' | '));
  await (await admin()).request.patch(`${BASE}/api/admin/exercises/${pushId}`, { data: { dailyTarget: 20 } });

  // Same entry edited on two devices.
  logs = await serverLogs(one.ctx);
  const target = logs.find((l) => l.reps === 1);
  await goOffline(one);
  await one.page.getByRole('button', { name: /Log reps: Push-ups/ }).click();
  let dialog = one.page.locator('dialog[open]');
  const rows = dialog.getByRole('button', { name: 'Edit entry' });
  await rows.last().click(); // the newest entry (reps 1)
  await dialog.getByRole('spinbutton', { name: 'Reps completed' }).last().fill('7');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await one.page.getByText('Entry updated.').first().waitFor();
  await one.page.keyboard.press('Escape');
  const other = await two.ctx.request.patch(`${BASE}/api/logs/${target.id}`, { data: { reps: 9 } });
  check('other device edited the same entry online', other.ok());
  await one.ctx.setOffline(false);
  await waitStatus(one.page, 'error', 30_000);
  let server = (await serverLogs(one.ctx)).find((l) => l.id === target.id);
  check('conflict detected, server value not overwritten silently', server.reps === 9);
  await one.page.locator('[data-sync-status]').click();
  let issue = one.page.getByTestId('sync-issue');
  const text = await issue.innerText();
  check('conflict shown with both values', /changed on another device/.test(text) && /9 reps/.test(text) && /7 reps/.test(text), text.replace(/\n/g, ' | '));
  await issue.getByRole('button', { name: 'Keep mine' }).click();
  await one.page.keyboard.press('Escape');
  await waitStatus(one.page, 'synced', 30_000);
  server = (await serverLogs(one.ctx)).find((l) => l.id === target.id);
  check('"Keep mine" applied on purpose', server.reps === 7);

  // Deleted on one device, edited on the other.
  await goOffline(one);
  await one.page.getByRole('button', { name: /Log reps: Push-ups/ }).click();
  dialog = one.page.locator('dialog[open]');
  await dialog.getByRole('button', { name: 'Edit entry' }).last().click();
  await dialog.getByRole('spinbutton', { name: 'Reps completed' }).last().fill('8');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await one.page.getByText('Entry updated.').first().waitFor();
  await one.page.keyboard.press('Escape');
  await two.ctx.request.delete(`${BASE}/api/logs/${target.id}`);
  await one.ctx.setOffline(false);
  await waitStatus(one.page, 'error', 30_000);
  await one.page.locator('[data-sync-status]').click();
  issue = one.page.getByTestId('sync-issue');
  check('edit of an entry deleted elsewhere: shown as a conflict', /deleted on another device/.test(await issue.innerText()), await issue.innerText());
  await issue.getByRole('button', { name: /Keep the server/ }).click();
  await one.page.keyboard.press('Escape');
  await waitStatus(one.page, 'synced', 30_000);
  check('"Keep the server’s" removes it here too', !(await serverLogs(one.ctx)).some((l) => l.id === target.id) && (await completedOn(one.page, 'Push-ups')) === 10);
  await one.ctx.close();
  await two.ctx.close();
});

// ================================================================== E. Authentication

await section('E. Sign-in, sessions and accounts', async () => {
  const d = await device('E');
  const u = await register(d.ctx);
  await openDashboard(d.page);
  await waitStatus(d.page, 'synced');
  await d.ctx.setOffline(true);
  await d.page.goto(`${BASE}/dashboard`);
  await d.page.getByRole('button', { name: /Log reps: Push-ups/ }).waitFor();
  check('opens offline from the earlier sign-in', d.page.url().endsWith('/dashboard'));
  await d.page.goto(`${BASE}/admin/dashboard`);
  await d.page.waitForTimeout(800);
  check('no admin pages offline for a user', !d.page.url().includes('/admin'), d.page.url());
  await d.page.goto(`${BASE}/dashboard`);
  await d.page.getByRole('button', { name: /Log reps: Push-ups/ }).waitFor();

  // Session ends while offline (expired / revoked): data kept, sign in again, sync resumes.
  await logReps(d.page, 'Squats', 4);
  await d.ctx.clearCookies();
  await d.ctx.setOffline(false);
  await d.page.waitForURL('**/login', { timeout: 30_000 });
  // The URL changes a moment before the sign-in page has rendered its notice: wait for it (still fails if it never shows).
  check(
    'ended session: asked to sign in again, with the reason',
    await d.page
      .getByText(/Sign in again to sync/)
      .waitFor({ timeout: 5_000 })
      .then(() => true, () => false),
  );
  check('ended session: the unsynced entry was not sent', (await serverLogs(await loginCtx(u))).length === 0);
  await d.page.getByLabel('Username or email').fill(u.username);
  await d.page.getByLabel('Password').fill(u.password);
  await d.page.getByRole('button', { name: 'Sign in' }).click();
  await d.page.waitForURL('**/dashboard');
  await waitStatus(d.page, 'synced', 30_000);
  check('after signing in again the kept entry synced', (await serverLogs(d.ctx)).filter((l) => l.reps === 4).length === 1);

  // Switching accounts on one device: separate databases, no mixing.
  await d.page.getByRole('button', { name: 'Sign out' }).first().click().catch(() => undefined);
  await d.page.waitForURL('**/login', { timeout: 10_000 }).catch(async () => {
    await d.page.evaluate(() => fetch('/api/auth/logout', { method: 'POST' }));
  });
  const other = await register(d.ctx);
  await openDashboard(d.page);
  await waitStatus(d.page, 'synced');
  check('second account sees none of the first account’s data', (await completedOn(d.page, 'Squats')) === 0);
  const dbs = await userDatabases(d.page);
  check('first account’s local copy removed on sign-out (nothing was pending)', !dbs.includes(`wt-user-${u.id}`) && dbs.includes(`wt-user-${other.id}`), dbs.join(','));

  // Account deleted on the server while the device is offline.
  await goOffline(d);
  await logReps(d.page, 'Push-ups', 2);
  await (await admin()).request.delete(`${BASE}/api/admin/users/${other.id}`);
  await d.ctx.setOffline(false);
  await d.page.waitForURL('**/login', { timeout: 30_000 });
  await d.page.waitForTimeout(800);
  const left = await userDatabases(d.page);
  check('deleted account: signed out and its local data removed, nothing synced', !left.includes(`wt-user-${other.id}`), left.join(','));
  await d.ctx.close();
});

async function loginCtx(u) {
  const ctx = await browser.newContext();
  await ctx.request.post(`${BASE}/api/auth/login`, { data: { username: u.username, password: u.password } });
  return ctx;
}

// ================================================================== F. Backdated workouts

await section('F. Previous days offline', async () => {
  const d = await device('F');
  await register(d.ctx, { backdateDays: 4 });
  await openDashboard(d.page);
  await waitStatus(d.page, 'synced');
  await goOffline(d);
  const yesterday = day(-1);
  const addPast = async (exercise, reps, date = yesterday) => {
    await d.page.getByRole('button', { name: 'Add previous workout' }).click();
    const dialog = d.page.locator('dialog[open]');
    await dialog.getByLabel('Workout date').fill(date);
    await dialog.getByLabel('Exercise', { exact: true }).selectOption({ label: exercise }).catch(async () => {
      await dialog.getByLabel('Exercise', { exact: true }).click();
      await d.page.getByRole('option', { name: exercise }).click();
    });
    await dialog.getByLabel('Completed reps').fill(String(reps));
    await dialog.getByRole('button', { name: 'Save workout' }).click();
    return dialog;
  };
  let dialog = await addPast('Push-ups', 15);
  await d.page.getByText(/15 reps of Push-ups saved for/).first().waitFor();
  check('previous day logged offline', true);
  await dialog.getByLabel('Exercise', { exact: true }).selectOption({ label: 'Squats' });
  await dialog.getByLabel('Completed reps').fill('25');
  await dialog.getByRole('button', { name: 'Save workout' }).click();
  await d.page.getByText(/25 reps of Squats saved for/).first().waitFor();
  await dialog.getByLabel('Exercise', { exact: true }).selectOption({ label: 'Push-ups' });
  await dialog.getByLabel('Completed reps').fill('5');
  await dialog.getByRole('button', { name: 'Save workout' }).click();
  await d.page.getByText(/5 reps of Push-ups saved for/).first().waitFor();
  check('several exercises and several entries of one exercise on the same past day', (await pendingCount(d.page)) === 3);

  await dialog.getByLabel('Workout date').fill(day(1));
  await dialog.getByLabel('Completed reps').fill('5');
  await dialog.getByRole('button', { name: 'Save workout' }).click();
  check('future day refused on the device', await dialog.getByText(/today or an earlier day/i).first().isVisible());
  await dialog.getByLabel('Workout date').fill(day(-3));
  await d.page.waitForTimeout(400);
  const options = await dialog.getByLabel('Exercise', { exact: true }).locator('option').allInnerTexts();
  check('exercise availability checked for that day (none existed yet)', options.length === 1 && options[0] === 'No exercises were available on this day.', options.join(','));
  await d.page.keyboard.press('Escape');

  check("today's dashboard is unchanged by past entries", (await completedOn(d.page, 'Push-ups')) === 0);
  await goOnline(d);
  const logs = await serverLogs(d.ctx);
  check('past entries synced with their own date', logs.length === 3 && logs.every((l) => l.date === yesterday), JSON.stringify(logs.map((l) => l.date)));
  const timeline = await (await d.ctx.request.get(`${BASE}/api/stats/timeline?range=7d`)).json();
  const y = timeline.days?.find((p) => p.date === yesterday);
  check('statistics count them on the workout date', y?.total === 45 && timeline.days.find((p) => p.date === day())?.total === 0, JSON.stringify(y));
  await d.page.goto(`${BASE}/profile`);
  await d.page.getByText('Total reps').first().waitFor();
  check('local statistics agree (45 total)', /Total reps\s*\n\s*45\b/.test(await d.page.locator('main').innerText()));
  await d.ctx.close();
});

// ================================================================== G. Reset statistics

await section('G. Reset with pending changes', async () => {
  const one = await device('G1');
  const u = await register(one.ctx);
  await openDashboard(one.page);
  await logReps(one.page, 'Push-ups', 10);
  await waitStatus(one.page, 'synced');

  // Another device resets while this one holds an unsent entry from before the reset.
  await goOffline(one);
  await logReps(one.page, 'Squats', 6);
  const two = await loginCtx(u);
  const reset = await two.request.post(`${BASE}/api/stats/reset`, { data: { confirm: 'RESET_ALL_STATISTICS' } });
  check('reset done on another device', reset.ok());
  await one.ctx.setOffline(false);
  await waitStatus(one.page, ['error', 'synced'], 30_000);
  await one.page.waitForTimeout(1000);
  check('old entries not brought back by the stale device', (await serverLogs(two)).length === 0);
  await one.page.locator('[data-sync-status]').click();
  const issue = one.page.getByTestId('sync-issue');
  check('stale change shown as a conflict, not silently applied', /reset after this change/.test(await issue.innerText().catch(() => '')));
  await issue.getByRole('button', { name: /Keep the server/ }).click();
  await one.page.keyboard.press('Escape');
  await waitStatus(one.page, 'synced');
  check('device shows zero after the reset', (await completedOn(one.page, 'Push-ups')) === 0 && (await completedOn(one.page, 'Squats')) === 0);

  // Reset on this device while something is still waiting to sync.
  await one.page.route('**/api/sync/push', (route) => route.fulfill({ status: 503, body: '{}', contentType: 'application/json' }));
  await logReps(one.page, 'Pull-ups', 4);
  await one.page.goto(`${BASE}/settings`); // reset lives with the account settings (Wave: /settings)
  await one.page.getByRole('button', { name: 'Reset All Statistics' }).click().catch(() => undefined);
  const dlg = one.page.locator('dialog[open]');
  await dlg.getByRole('checkbox').check();
  await dlg.getByRole('button', { name: 'Delete all statistics' }).click();
  await one.page.getByText('All statistics were reset successfully.').first().waitFor();
  await one.page.unroute('**/api/sync/push');
  await one.page.goto(`${BASE}/dashboard`);
  await one.page.getByRole('button', { name: /Log reps: Push-ups/ }).waitFor();
  await waitStatus(one.page, 'synced', 30_000);
  check('pending entry from before the reset dropped, not synced', (await serverLogs(two)).length === 0 && (await completedOn(one.page, 'Pull-ups')) === 0);
  const me = await (await two.request.get(`${BASE}/api/auth/me`)).json();
  const dash = await serverDashboard(two);
  check('account and published exercises kept', me.user?.id === u.id && dash.exercises.length >= 4);
  const summary = await (await two.request.get(`${BASE}/api/stats/summary`)).json();
  check('statistics are zero', summary.totalReps === 0 && summary.totalLogs === 0);
  await one.ctx.close();
  await two.close();
});

// ------------------------------------------------------------------ report

await adminCtx?.close();
await browser.close();
group = 'all';
check('no uncaught page errors', pageErrors.length === 0, pageErrors.slice(0, 5).join(' | '));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
