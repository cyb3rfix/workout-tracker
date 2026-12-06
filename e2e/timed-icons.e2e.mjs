/**
 * Browser test for custom exercise icons (admin uploads) and duration-based (timed) workouts.
 *
 *   A. Icons: add (PNG/SVG) with live preview, appears without reload, used by an exercise, seen by a USER;
 *      rejected files (wrong type by content, unsafe SVG, too large); USER cannot upload; in-use delete asks
 *      for a replacement and never deletes the exercise; a broken image falls back; no internal paths leak.
 *   B. Timer: admin creates/edits a DURATION goal (h/m/s, validation, values kept); Ready (no auto-start),
 *      Countdown, Goal achieved, Overtime, reload keeps the timer, Finish summary, early finish, double Finish,
 *      interrupted (away / clock changed), one timer at a time, stats on the profile.
 *   C. Offline: session finished offline syncs once; pending session survives sign-out and an expired
 *      session; reset elsewhere with a pending session; account deletion clears the timer.
 *
 * Needs a FRESH throwaway database seeded with `--with-exercises` and the server on E2E_BASE_URL (default
 * :4100). E2E_DATABASE_FILE is that database (refuses dev.db / workouts.db).
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:4100';
const DB_FILE = process.env.E2E_DATABASE_FILE;
if (!DB_FILE || !fs.existsSync(DB_FILE)) throw new Error('Set E2E_DATABASE_FILE to the throwaway database the test server uses.');
if (/(^|[\\/])(dev|workouts)\.db$/i.test(DB_FILE)) throw new Error('Refusing to run against a real database file.');
const OUT = fileURLToPath(new URL('./screenshots/', import.meta.url));
fs.mkdirSync(OUT, { recursive: true });

const env = {};
try {
  for (const line of fs.readFileSync(path.join(ROOT, 'server', '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*"?(.*?)"?\s*$/);
    if (m) env[m[1]] = m[2];
  }
} catch {
  /* no .env */
}
const ADMIN_USER = process.env.E2E_ADMIN_USER ?? env.SEED_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? env.SEED_ADMIN_PASSWORD ?? 'admin';

// ------------------------------------------------------------------ reporting

const results = [];
let group = '';
const check = (name, ok, extra = '') => {
  results.push({ group, name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${group}] ${name}${extra && !ok ? `  — ${extra}` : ''}`);
};
async function section(name, fn) {
  group = name;
  try {
    await fn();
  } catch (err) {
    check('section finished without an exception', false, String(err?.stack ?? err).split('\n').slice(0, 14).join(' | '));
  }
}

// ------------------------------------------------------------------ images

function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** A real RGBA PNG: a filled square in one colour. */
function png(size, [r, g, b]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const row = Buffer.alloc(1 + size * 4);
  for (let x = 0; x < size; x++) row.set([r, g, b, 255], 1 + x * 4);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const file = (name, mimeType, buffer) => ({ name, mimeType, buffer });

// ------------------------------------------------------------------ helpers

const browser = await chromium.launch(process.env.E2E_CHANNEL ? { channel: process.env.E2E_CHANNEL } : {});
const pageErrors = [];
const id = Date.now().toString(36);
let n = 0;

async function device(name, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, locale: 'en-US', timezoneId: 'Asia/Riyadh', ...opts });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => pageErrors.push(`[${name}] ${e.message}`));
  return { ctx, page, name };
}

async function register(ctx) {
  const username = `tm_${id}_${++n}`;
  const r = await ctx.request.post(`${BASE}/api/auth/register`, {
    data: { username, email: `${username}@example.com`, password: 'pw', confirmPassword: 'pw', timezone: 'Asia/Riyadh' },
  });
  if (!r.ok()) throw new Error(`register failed: ${r.status()} ${await r.text()}`);
  const { user } = await r.json();
  return { ...user, username, password: 'pw' };
}
async function loginCtx(u) {
  const ctx = await browser.newContext();
  await ctx.request.post(`${BASE}/api/auth/login`, { data: { username: u.username, password: u.password } });
  return ctx;
}
async function serverSessions(ctx) {
  const r = await ctx.request.get(`${BASE}/api/sessions?page=1&pageSize=100`);
  if (!r.ok()) throw new Error(`GET /sessions ${r.status()}`);
  return (await r.json()).items;
}

const status = (page) => page.locator('[data-sync-status]').getAttribute('data-sync-status');
async function waitStatus(page, wanted, timeout = 20_000) {
  const list = Array.isArray(wanted) ? wanted : [wanted];
  await page.waitForFunction((w) => w.includes(document.querySelector('[data-sync-status]')?.getAttribute('data-sync-status')), list, { timeout });
}
async function goOffline(d) {
  await d.ctx.setOffline(true);
  await waitStatus(d.page, 'offline').catch(async () => {
    await d.page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await waitStatus(d.page, 'offline');
  });
}

// One admin browser, used through the UI (sections A/B) and the API.
const A = await device('admin', { viewport: { width: 1280, height: 900 } });
await A.page.goto(`${BASE}/admin/login`);
await A.page.getByLabel('Username or email').fill(ADMIN_USER);
await A.page.getByLabel('Password').fill(ADMIN_PASSWORD);
await A.page.getByRole('button', { name: 'Sign in' }).click();
await A.page.waitForURL('**/admin/dashboard');
const adminReq = A.ctx.request;
const dlg = A.page.locator('dialog[open]').last();

async function adminExercises() {
  const body = await (await adminReq.get(`${BASE}/api/admin/exercises?pageSize=100`)).json();
  return body.items ?? body.exercises ?? body;
}
async function createTimed(name, targetSeconds) {
  const r = await adminReq.post(`${BASE}/api/admin/exercises`, { data: { name, goalType: 'DURATION', targetSeconds, status: 'ACTIVE' } });
  if (!r.ok()) throw new Error(`create timed: ${r.status()} ${await r.text()}`);
  return (await r.json()).exercise;
}

// ================================================================== A. Icons

let customKey;
let iconExerciseName = `Icon exercise ${id}`;
await section('A. Custom icons', async () => {
  const p = A.page;
  await p.goto(`${BASE}/admin/exercises`);
  await p.getByRole('button', { name: 'Add exercise' }).first().click();
  await dlg.getByLabel('Exercise name').fill(iconExerciseName);
  await dlg.getByLabel('Daily target (reps)').fill('12');
  await dlg.getByTestId('add-icon').click();
  const add = p.getByTestId('add-icon-form');
  await add.waitFor();
  check('"+ Add new icon" opens the upload form', await add.isVisible());

  // Rejected on the server by its content: a text file named .png.
  await add.getByLabel('Arabic name').fill('أيقونة');
  await add.getByLabel('English name').fill(`Kettle ${id}`);
  await add.locator('input[type=file]').setInputFiles(file('fake.png', 'image/png', Buffer.from('this is not an image at all, only text')));
  await add.getByRole('button', { name: 'Save' }).click();
  check('saving the icon form does not submit the exercise form', (await adminExercises()).every((e) => e.name !== iconExerciseName));
  check('file with the wrong content is rejected (magic bytes)', await p.getByText('Use an SVG, PNG or WebP image.').first().waitFor({ timeout: 8000 }).then(() => true, () => false));

  // Too large: refused before uploading.
  await add.locator('input[type=file]').setInputFiles(file('big.png', 'image/png', Buffer.concat([png(16, [0, 0, 0]), Buffer.alloc(140 * 1024)])));
  await add.getByRole('button', { name: 'Save' }).click();
  check('file over 128 KB is rejected', await p.getByText(/too large/).first().waitFor({ timeout: 5000 }).then(() => true, () => false));

  // A valid PNG: preview, save, appears and is selected without a reload.
  await add.locator('input[type=file]').setInputFiles(file('kettle.png', 'image/png', png(48, [220, 80, 20])));
  await add.getByTestId('icon-preview').waitFor();
  check('live preview shows the chosen image', (await add.getByTestId('icon-preview').evaluate((img) => img.naturalWidth)) === 48);
  await add.getByRole('button', { name: 'Save' }).click();
  await add.waitFor({ state: 'detached' });
  const customs = dlg.getByTestId('custom-icons').locator('input[type=radio]');
  check('new icon appears in the picker without a reload', (await customs.count()) >= 1);
  customKey = await dlg.getByTestId('custom-icons').locator('input[type=radio]:checked').getAttribute('value');
  check('new icon is selected for the exercise', !!customKey && customKey.startsWith('custom:'), String(customKey));
  await dlg.getByRole('button', { name: 'Save' }).click();
  await dlg.waitFor({ state: 'detached' });
  const ex = (await adminExercises()).find((e) => e.name === iconExerciseName);
  check('exercise saved with the custom icon', ex?.icon === customKey, ex?.icon);

  // Unsafe SVG: scripts are removed (sanitized) or the file is refused; never stored as uploaded.
  const evil = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" onclick="alert(3)"/><script>alert(1)</script><a href="https://evil.example"><circle cx="12" cy="12" r="10" onload="alert(2)"/></a></svg>`;
  const r1 = await adminReq.post(`${BASE}/api/admin/icons`, { data: { nameAr: 'خبيث', nameEn: `Evil ${id}`, data: Buffer.from(evil).toString('base64') } });
  if (r1.ok()) {
    const icon = (await r1.json()).icon;
    const img = await adminReq.get(`${BASE}/api/icons/${icon.id}/image`);
    const body = await img.text();
    check('unsafe SVG is stored sanitized (no script, handler or external link)', !/script|onload|evil\.example/i.test(body), body.slice(0, 200));
    check('SVG served with a locked-down CSP', /default-src 'none'/.test(img.headers()['content-security-policy'] ?? ''), img.headers()['content-security-policy']);
    await adminReq.delete(`${BASE}/api/admin/icons/${icon.id}`);
  } else {
    const code = (await r1.json()).error?.code;
    check('unsafe SVG refused', code === 'ICON_UNSAFE', code);
  }
  const r2 = await adminReq.post(`${BASE}/api/admin/icons`, {
    data: { nameAr: 'ك', nameEn: `Entity ${id}`, data: Buffer.from('<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg">&x;</svg>').toString('base64') },
  });
  check('SVG with an external entity is refused', r2.status() === 400 && (await r2.json()).error?.code === 'ICON_UNSAFE');

  // No internal paths in what the API returns.
  const list = await (await adminReq.get(`${BASE}/api/icons`)).json();
  const json = JSON.stringify(list);
  check('icon list has no file paths or storage details', !/[A-Za-z]:\\\\|\/(?:home|var|tmp|uploads)\/|prisma|\.db/i.test(json) && list.items.every((i) => !('path' in i) && !('data' in i)), json.slice(0, 200));
});

// ================================================================== A2. Icons as seen by a USER

await section('A2. Icons for users', async () => {
  const U = await device('icon-user');
  await register(U.ctx);
  await U.page.goto(`${BASE}/dashboard`);
  const row = U.page.locator('li').filter({ has: U.page.getByRole('button', { name: new RegExp(`Log reps: ${iconExerciseName}`) }) });
  await row.waitFor({ timeout: 20_000 });
  const img = row.locator('img').first();
  await img.waitFor();
  check('USER sees the custom icon on the dashboard', (await img.evaluate((el) => el.complete && el.naturalWidth > 0)) === true);
  const forbid = await U.ctx.request.post(`${BASE}/api/admin/icons`, { data: { nameAr: 'س', nameEn: 'x', data: png(32, [1, 2, 3]).toString('base64') } });
  check('USER cannot upload icons', forbid.status() === 403 || forbid.status() === 401, String(forbid.status()));
  const icons = await U.ctx.request.get(`${BASE}/api/icons`);
  check('USER can read the icon list', icons.ok());

  // A failing image falls back to the default icon without a page error.
  await U.page.route('**/api/icons/*/image', (r) => r.fulfill({ status: 404, body: '' }));
  await U.page.reload();
  await row.waitFor();
  await U.page.waitForTimeout(800);
  check('broken icon image falls back to a built-in icon', (await row.locator('img').count()) === 0 && (await row.locator('[data-icon] svg').count()) > 0);
  await U.page.unroute('**/api/icons/*/image');
  await U.page.screenshot({ path: `${OUT}custom-icon-user.png` });
  await U.ctx.close();
});

// ================================================================== A3. Deleting an icon in use

await section('A3. Deleting an icon in use', async () => {
  const p = A.page;
  await p.goto(`${BASE}/admin/exercises`);
  await p.getByRole('button', { name: 'Add exercise' }).first().click();
  await dlg.getByRole('button', { name: `Delete icon Kettle ${id}` }).click();
  await p.locator('dialog[open]').last().getByRole('button', { name: 'Delete', exact: true }).click();
  const inUse = p.getByTestId('icon-in-use');
  await inUse.waitFor({ timeout: 8000 });
  check('in-use icon: the affected exercises are listed', (await inUse.innerText()).includes(iconExerciseName));
  await inUse.getByRole('combobox').selectOption('plank');
  await p.getByRole('button', { name: 'Replace and delete' }).click();
  await inUse.waitFor({ state: 'detached' });
  check('icon removed from the picker', (await dlg.locator(`input[value="${customKey}"]`).count()) === 0);
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  const ex = (await adminExercises()).find((e) => e.name === iconExerciseName);
  check('exercise kept, switched to the replacement icon', ex?.icon === 'plank', ex?.icon);
  const gone = await adminReq.get(`${BASE}/api/icons/${customKey.slice('custom:'.length)}/image`);
  check('deleted icon image no longer served', gone.status() === 404, String(gone.status()));
});

// ================================================================== B. Timed exercise in the admin form

const PLANK = `Plank hold ${id}`;
await section('B1. Admin: duration goal', async () => {
  const p = A.page;
  await p.goto(`${BASE}/admin/exercises`);
  await p.getByRole('button', { name: 'Add exercise' }).first().click();
  await dlg.getByLabel('Exercise name').fill(PLANK);
  await dlg.getByRole('radio', { name: 'Duration' }).click();
  check('switching to Duration shows h/m/s instead of reps', (await dlg.getByTestId('goal-minutes').isVisible()) && !(await dlg.getByLabel('Daily target (reps)').count()));
  await dlg.getByRole('button', { name: 'Save' }).click();
  check('empty duration is refused', await dlg.getByText(/Enter a time between 1 second and 24 hours/).isVisible());
  await dlg.getByTestId('goal-minutes').fill('75');
  await dlg.getByRole('button', { name: 'Save' }).click();
  check('minutes over 59 are refused', await dlg.getByText(/Enter a time between 1 second and 24 hours/).isVisible());
  await dlg.getByTestId('goal-hours').fill('25');
  await dlg.getByTestId('goal-minutes').fill('0');
  await dlg.getByRole('button', { name: 'Save' }).click();
  check('more than 24 hours is refused', await dlg.getByText(/Enter a time between 1 second and 24 hours/).isVisible());
  await dlg.getByTestId('goal-hours').fill('0');
  await dlg.getByTestId('goal-minutes').fill('1');
  await dlg.getByTestId('goal-seconds').fill('30');
  await dlg.getByRole('button', { name: 'Save' }).click();
  await dlg.waitFor({ state: 'detached' });
  let ex = (await adminExercises()).find((e) => e.name === PLANK);
  check('saved as DURATION, 90 seconds', ex?.goalType === 'DURATION' && ex?.targetSeconds === 90, JSON.stringify({ g: ex?.goalType, s: ex?.targetSeconds }));

  // Editing keeps the values; a change of goal is recorded in the target history.
  const row = p.locator('li', { hasText: PLANK });
  await row.getByRole('button', { name: 'Edit' }).click();
  const kept = [await dlg.getByTestId('goal-hours').inputValue(), await dlg.getByTestId('goal-minutes').inputValue(), await dlg.getByTestId('goal-seconds').inputValue()];
  check('edit form shows the saved duration (0/1/30)', kept.join('/') === '0/1/30', kept.join('/'));
  await dlg.getByTestId('goal-seconds').fill('0');
  await dlg.getByRole('button', { name: 'Save' }).click();
  await dlg.waitFor({ state: 'detached' });
  ex = (await adminExercises()).find((e) => e.name === PLANK);
  check('duration changed to 60 seconds', ex?.targetSeconds === 60);
  await p.screenshot({ path: `${OUT}timed-admin.png` });

  // A REPS exercise stays REPS when edited.
  const reps = (await adminExercises()).find((e) => e.name === 'Push-ups');
  check('existing exercises stay REPS', reps?.goalType === 'REPS');
});

// ================================================================== B2. The timer

const timerKey = (u) => `wt-timer-${u.id}`;
const readTimerLS = (page, u) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null'), timerKey(u));
/** Moves the running timer back in time (as if started `sec` seconds ago) and reloads. */
async function shiftTimer(page, u, startAgo, seenAgo = 0) {
  await page.evaluate(
    ([k, s, seen]) => {
      const t = JSON.parse(localStorage.getItem(k));
      t.startedAt = new Date(Date.now() - s * 1000).toISOString();
      t.lastSeenAt = new Date(Date.now() - seen * 1000).toISOString();
      localStorage.setItem(k, JSON.stringify(t));
    },
    [timerKey(u), startAgo, seenAgo],
  );
  await page.reload();
}
const timerDialog = (page) => page.locator('dialog[open]');
async function openTimer(page, name) {
  await page.getByRole('button', { name: new RegExp(`^(Start|Open timer): ${name}`) }).click();
  await timerDialog(page).getByTestId('timer').waitFor();
}
const clockText = (page) => page.getByTestId('timer-clock').innerText();
const toSec = (s) => s.replace('+', '').split(':').map(Number).reduce((a, b) => a * 60 + b, 0);

let B;
let userB;
await section('B2. Timer', async () => {
  B = await device('B');
  userB = await register(B.ctx);
  await B.page.goto(`${BASE}/dashboard`);
  await B.page.getByTestId('timed-row').filter({ hasText: PLANK }).waitFor({ timeout: 20_000 });
  check('timed exercise shows Start on the dashboard', await B.page.getByRole('button', { name: `Start: ${PLANK}` }).isVisible());

  await openTimer(B.page, PLANK);
  const d = timerDialog(B.page);
  await d.getByTestId('timer-ready').waitFor();
  await B.page.waitForTimeout(1500);
  check('Ready: nothing starts on its own', (await readTimerLS(B.page, userB)) === null && (await d.getByTestId('timer-ready').isVisible()));

  await d.getByTestId('timer-start').click();
  await d.getByTestId('timer-clock').waitFor();
  await B.page.waitForTimeout(2200);
  const left = toSec(await clockText(B.page));
  check('Countdown: time left goes down from the goal', left >= 56 && left <= 59, String(left));
  check('Countdown: progress ring shown', (await d.locator('svg circle').count()) >= 2);

  // Other timed exercise blocked while one runs.
  const OTHER = `Wall sit ${id}`;
  await createTimed(OTHER, 30);

  // Survives a reload: the time comes from the start timestamp.
  await shiftTimer(B.page, userB, 58);
  await B.page.getByTestId('timer-banner').waitFor({ timeout: 15_000 });
  check('after a reload a banner shows the unfinished timer', (await B.page.getByTestId('timer-banner').innerText()).includes(PLANK));
  await openTimer(B.page, PLANK);
  await d.getByTestId('timer-achieved').waitFor({ timeout: 8000 });
  check('Goal achieved: "Congratulations! Goal Achieved!"', (await d.getByTestId('timer-achieved').innerText()).includes('Congratulations! Goal Achieved!'));
  await B.page.waitForTimeout(1200);
  const over = await clockText(B.page);
  check('Overtime: counts up past the goal, shown with +', over.startsWith('+') && toSec(over) >= 1, over);
  await B.page.screenshot({ path: `${OUT}timed-overtime.png` });
  await B.page.keyboard.press('Escape');

  await B.page.reload();
  await B.page.getByRole('button', { name: `Start: ${OTHER}` }).click();
  check('second timer blocked while one runs', await timerDialog(B.page).getByTestId('timer-start').isDisabled());
  await B.page.keyboard.press('Escape');

  // Overtime has no limit: 10 minutes over.
  await shiftTimer(B.page, userB, 60 + 600, 0);
  await openTimer(B.page, PLANK);
  check('Overtime keeps counting (no cap)', toSec(await clockText(B.page)) >= 600, await clockText(B.page));

  // Finish twice in a row: one session.
  // Two clicks in the same tick, before React can re-render.
  await d.getByTestId('timer-finish').evaluate((b) => {
    b.click();
    b.click();
  });
  await d.getByTestId('timer-summary').waitFor({ timeout: 15_000 });
  const sum = await d.getByTestId('timer-summary').innerText();
  check('summary: target, actual, extra and Achieved', /Target[\s\S]*1 min/.test(sum) && /Actual[\s\S]*11 min/.test(sum) && /Extra[\s\S]*10 min/.test(sum) && /Achieved/.test(sum), sum.replace(/\n/g, ' | '));
  check('timer cleared after saving', (await readTimerLS(B.page, userB)) === null);
  await waitStatus(B.page, 'synced', 30_000);
  const plankId = (await adminExercises()).find((e) => e.name === PLANK).id;
  const saved = (await serverSessions(B.ctx)).filter((s) => s.exerciseId === plankId);
  check('double Finish stored exactly one session', saved.length === 1, String(saved.length));
  check('actual duration saved (≈660 s)', saved[0] && Math.abs(saved[0].durationSeconds - 660) <= 3 && saved[0].goalAchieved, JSON.stringify(saved[0]));
  await d.getByRole('button', { name: 'Close' }).last().click();

  // A second session the same day: the goal is already met, so it is an extra session (kept, counted as extra).
  await openTimer(B.page, PLANK);
  await d.getByTestId('timer-start').click();
  await shiftTimer(B.page, userB, 20);
  await openTimer(B.page, PLANK);
  await d.getByTestId('timer-finish').click();
  await d.getByTestId('timer-summary').waitFor();
  const again = await d.getByTestId('timer-summary').innerText();
  check('second session after the goal: Extra Session, all of it extra', /Extra Session/.test(again) && /Counted[\s\S]*0 s/.test(again) && /Extra[\s\S]*(19|20|21) s/.test(again), again.replace(/\n/g, ' | '));
  await d.getByRole('button', { name: 'Close' }).last().click();

  // Early finish (nothing done yet today): allowed, not achieved, shows what was left.
  {
    const E = await device('early');
    const userE = await register(E.ctx);
    await E.page.goto(`${BASE}/dashboard`);
    await openTimer(E.page, PLANK);
    const ed = timerDialog(E.page);
    await ed.getByTestId('timer-start').click();
    await shiftTimer(E.page, userE, 20);
    await openTimer(E.page, PLANK);
    await ed.getByTestId('timer-finish').click();
    await ed.getByTestId('timer-summary').waitFor();
    const early = await ed.getByTestId('timer-summary').innerText();
    check('early finish: saved as Not achieved with the time remaining', /Not achieved/.test(early) && /Remaining[\s\S]*(39|40|41) s/.test(early), early.replace(/\n/g, ' | '));
    await E.ctx.close();
  }

  // Same session id sent twice to the API: one row, 201 then 200.
  const exId = (await adminExercises()).find((e) => e.name === PLANK).id;
  const now = Date.now();
  const payload = {
    id: crypto.randomUUID(),
    exerciseId: exId,
    date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date()),
    targetSeconds: 60,
    durationSeconds: 30,
    startedAt: new Date(now - 30_000).toISOString(),
    completedAt: new Date(now).toISOString(),
  };
  const s1 = await B.ctx.request.post(`${BASE}/api/sessions`, { data: payload });
  const s2 = await B.ctx.request.post(`${BASE}/api/sessions`, { data: payload });
  check('server: same session twice → 201 then 200, one row', s1.status() === 201 && s2.status() === 200 && (await serverSessions(B.ctx)).filter((s) => s.id === payload.id).length === 1);
  const bad = await B.ctx.request.post(`${BASE}/api/sessions`, { data: { ...payload, id: crypto.randomUUID(), durationSeconds: 0 } });
  check('server: zero duration refused', bad.status() === 400);
  await B.ctx.request.delete(`${BASE}/api/sessions/${payload.id}`);

  // Interrupted: app closed for a long time.
  await B.page.reload();
  await openTimer(B.page, PLANK);
  await d.getByTestId('timer-start').click();
  await shiftTimer(B.page, userB, 40 * 60, 30 * 60);
  await B.page.getByTestId('timer-banner').waitFor();
  check('interrupted timer flagged on the dashboard', /interrupted/i.test(await B.page.getByTestId('timer-banner').innerText()));
  await B.page.getByTestId('timer-banner').getByRole('button').click();
  await d.getByTestId('timer-interrupted').waitFor();
  const choices = await d.getByTestId('timer-interrupted').innerText();
  check('interrupted: choice between "until now" and "until last seen"', /Count until now \(40 min\)/.test(choices) && /Count until last seen \(10 min\)/.test(choices), choices.replace(/\n/g, ' | '));
  await d.getByRole('button', { name: /Count until last seen/ }).click();
  await d.getByTestId('timer-summary').waitFor();
  check('interrupted: the chosen time is saved (10 min)', /Actual[\s\S]*10 min/.test(await d.getByTestId('timer-summary').innerText()));
  await d.getByRole('button', { name: 'Close' }).last().click();

  // Clock moved backwards: only the followed time can be counted.
  await openTimer(B.page, PLANK);
  await d.getByTestId('timer-start').click();
  await B.page.evaluate((k) => {
    const t = JSON.parse(localStorage.getItem(k));
    t.startedAt = new Date(Date.now() + 10 * 60_000).toISOString();
    t.lastSeenAt = new Date(Date.now() + 10 * 60_000 + 15_000).toISOString();
    localStorage.setItem(k, JSON.stringify(t));
  }, timerKey(userB));
  await B.page.reload();
  await openTimer(B.page, PLANK);
  const clock = await d.getByTestId('timer-interrupted').innerText().catch(() => '');
  check('clock changed: interrupted, without "until now"', /clock changed/.test(clock) && !/Count until now/.test(clock), clock.replace(/\n/g, ' | '));
  await d.getByRole('button', { name: 'Discard' }).click();
  await B.page.locator('dialog[open]').last().getByRole('button', { name: 'Discard' }).click();
  check('discard clears the timer', (await readTimerLS(B.page, userB)) === null);
  await B.page.keyboard.press('Escape');

  // Dashboard and profile statistics.
  await B.page.reload();
  await B.page.getByTestId('timed-row').first().waitFor();
  await B.page.getByText('Time today').first().waitFor({ timeout: 10_000 }).catch(() => undefined);
  const hero = await B.page.locator('main').innerText();
  check('dashboard: time today shown separately from reps', /Time today/.test(hero));
  const tl = B.page.locator('main').getByText(/^\d+ min\b/).first();
  check('dashboard timeline lists timed sessions', await tl.isVisible().catch(() => false));
  await B.page.goto(`${BASE}/profile`);
  const stats = B.page.getByTestId('timed-stats');
  await stats.waitFor({ timeout: 15_000 });
  const st = await stats.innerText();
  // Goals achieved counts (day, exercise) pairs: one day of Plank here. The two sessions after the goal are extra.
  check('profile: timed stats (total, counted, extra, sessions, achieved, best)', /Total time/.test(st) && /Sessions\s*\n\s*3/.test(st) && /Goals achieved\s*\n\s*1\b/.test(st) && /Counted time\s*\n\s*1 min\b/.test(st) && /Extra sessions\s*\n\s*2/.test(st) && /Best session\s*\n\s*11 min/.test(st), st.slice(0, 400).replace(/\n/g, ' | '));
  check('profile: rep totals unaffected by time', /Total reps\s*\n\s*0\b/.test(await B.page.locator('main').innerText()));
  check('profile: timed sessions history', (await B.page.locator('[data-session-id]').count()) === 3);
  await B.page.screenshot({ path: `${OUT}timed-profile.png`, fullPage: true });
});

// ================================================================== C. Offline

await section('C1. Offline session', async () => {
  const d = timerDialog(B.page);
  await B.page.goto(`${BASE}/dashboard`);
  await waitStatus(B.page, 'synced');
  const before = (await serverSessions(B.ctx)).length;
  await goOffline(B);
  await openTimer(B.page, PLANK);
  await d.getByTestId('timer-start').click();
  await shiftTimer(B.page, userB, 75);
  await openTimer(B.page, PLANK);
  await d.getByTestId('timer-finish').click();
  await d.getByTestId('timer-summary').waitFor();
  check('finished offline: summary shown, kept on the device', Number(await B.page.locator('[data-sync-status]').getAttribute('data-pending')) === 1);
  await d.getByRole('button', { name: 'Close' }).last().click();
  check('server not reached yet', (await serverSessions(B.ctx)).length === before);
  await B.ctx.setOffline(false);
  await waitStatus(B.page, 'synced', 30_000);
  check('back online: synced exactly once', (await serverSessions(B.ctx)).length === before + 1);
});

await section('C2. Pending session across sign-out and an expired session', async () => {
  const d = timerDialog(B.page);
  await goOffline(B);
  await openTimer(B.page, PLANK);
  await d.getByTestId('timer-start').click();
  await shiftTimer(B.page, userB, 65);
  await openTimer(B.page, PLANK);
  await d.getByTestId('timer-finish').click();
  await d.getByTestId('timer-summary').waitFor();
  await d.getByRole('button', { name: 'Close' }).last().click();
  // The session ends while the change waits (expired/revoked cookie).
  await B.ctx.clearCookies();
  await B.ctx.setOffline(false);
  await B.page.waitForURL('**/login', { timeout: 30_000 });
  const ctx2 = await loginCtx(userB);
  const mid = (await serverSessions(ctx2)).length;
  await B.page.getByLabel('Username or email').fill(userB.username);
  await B.page.getByLabel('Password').fill(userB.password);
  await B.page.getByRole('button', { name: 'Sign in' }).click();
  await B.page.waitForURL('**/dashboard');
  await waitStatus(B.page, 'synced', 30_000);
  check('expired session: pending session kept and synced after signing in', (await serverSessions(B.ctx)).length === mid + 1);

  // Sign out with a pending session: kept on the device, synced at the next sign-in.
  await goOffline(B);
  await openTimer(B.page, PLANK);
  await d.getByTestId('timer-start').click();
  await shiftTimer(B.page, userB, 70);
  await openTimer(B.page, PLANK);
  await d.getByTestId('timer-finish').click();
  await d.getByTestId('timer-summary').waitFor();
  await d.getByRole('button', { name: 'Close' }).last().click();
  await B.ctx.setOffline(false);
  await B.page.route('**/api/sync/push', (r) => r.fulfill({ status: 503, body: '{"error":{"code":"TEMPORARY"}}', contentType: 'application/json' }));
  await B.page.getByRole('button', { name: 'Sign out' }).first().click();
  await B.page.getByRole('button', { name: 'Sign out anyway' }).click();
  await B.page.waitForURL('**/login');
  await B.page.unroute('**/api/sync/push');
  const dbs = await B.page.evaluate(async () => (await indexedDB.databases()).map((x) => x.name));
  check('sign-out with a pending session keeps the local copy', dbs.includes(`wt-user-${userB.id}`), dbs.join(','));
  const prev = (await serverSessions(ctx2)).length;
  await B.page.getByLabel('Username or email').fill(userB.username);
  await B.page.getByLabel('Password').fill(userB.password);
  await B.page.getByRole('button', { name: 'Sign in' }).click();
  await B.page.waitForURL('**/dashboard');
  await waitStatus(B.page, 'synced', 30_000);
  check('…and it syncs at the next sign-in', (await serverSessions(B.ctx)).length === prev + 1);
  await ctx2.close();
});

await section('C3. Reset elsewhere with a pending session', async () => {
  const d = timerDialog(B.page);
  await goOffline(B);
  await openTimer(B.page, PLANK);
  await d.getByTestId('timer-start').click();
  await shiftTimer(B.page, userB, 61);
  await openTimer(B.page, PLANK);
  await d.getByTestId('timer-finish').click();
  await d.getByTestId('timer-summary').waitFor();
  await d.getByRole('button', { name: 'Close' }).last().click();
  // Another device resets the statistics.
  const other = await loginCtx(userB);
  const r = await other.request.post(`${BASE}/api/stats/reset`, { data: { confirm: 'RESET_ALL_STATISTICS' } });
  check('reset on another device', r.ok(), String(r.status()));
  await B.ctx.setOffline(false);
  await waitStatus(B.page, 'error', 30_000);
  await B.page.locator('[data-sync-status]').click();
  const issue = B.page.getByTestId('sync-issue');
  await issue.waitFor();
  check('pending session shown as a choice after the reset', /Session|session/.test(await issue.innerText()), (await issue.innerText()).replace(/\n/g, ' | '));
  await issue.getByRole('button', { name: 'Keep mine' }).click();
  await B.page.keyboard.press('Escape');
  await waitStatus(B.page, 'synced', 30_000);
  const left = await serverSessions(other);
  check('"Keep mine": only the kept session is on the server after the reset', left.length === 1 && Math.abs(left[0].durationSeconds - 61) <= 2, JSON.stringify(left.map((s) => s.durationSeconds)));
  await other.close();
});

await section('C4. Account deletion clears the timer', async () => {
  const d = timerDialog(B.page);
  await B.page.goto(`${BASE}/dashboard`);
  await openTimer(B.page, PLANK);
  await d.getByTestId('timer-start').click();
  await B.page.keyboard.press('Escape');
  check('timer running before deletion', (await readTimerLS(B.page, userB)) !== null);
  await adminReq.delete(`${BASE}/api/admin/users/${userB.id}`);
  await B.page.reload().catch(() => undefined);
  await B.page.waitForURL('**/login', { timeout: 30_000 });
  await B.page.waitForTimeout(800);
  check('deleted account: its timer and local data are gone', (await readTimerLS(B.page, userB)) === null && !(await B.page.evaluate(async () => (await indexedDB.databases()).map((x) => x.name))).includes(`wt-user-${userB.id}`));
});

// ================================================================== D. Look: RTL, dark, phone

await section('D. Arabic, dark, phone', async () => {
  const P = await device('phone', { viewport: { width: 390, height: 844 }, colorScheme: 'dark', locale: 'ar' });
  const u = await register(P.ctx);
  await P.page.goto(`${BASE}/dashboard`);
  await P.page.evaluate(() => localStorage.setItem('wt.lang', 'ar'));
  await P.page.reload();
  await P.page.getByTestId('timed-row').first().waitFor({ timeout: 20_000 });
  await P.page.getByTestId('timed-row').filter({ hasText: PLANK }).getByRole('button').click();
  await P.page.getByTestId('timer-start').click();
  await shiftTimer(P.page, u, 61);
  await P.page.getByTestId('timer-banner').getByRole('button').click();
  await P.page.getByTestId('timer-achieved').waitFor();
  check('Arabic celebration text', (await P.page.getByTestId('timer-achieved').innerText()).includes('أحسنت! لقد حققت هدفك!'));
  check('page is RTL', (await P.page.evaluate(() => document.documentElement.dir)) === 'rtl');
  const overflow = await P.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check('phone: no horizontal overflow with the timer open', overflow <= 0, String(overflow));
  await P.page.waitForTimeout(700); // let the sheet's entrance finish
  await P.page.screenshot({ path: `${OUT}timed-phone-ar-dark.png` });
  await P.ctx.close();
});

await browser.close();
const db = new DatabaseSync(DB_FILE);
db.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (pageErrors.length) console.log(`page errors:\n  ${pageErrors.join('\n  ')}`);
process.exit(failed.length || pageErrors.length ? 1 : 0);
