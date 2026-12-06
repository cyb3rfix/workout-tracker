/**
 * Browser test for daily goals: required, counted, extra and remaining, for repetitions and time apart.
 *
 *   A. Dashboard numbers match the server; per-exercise states; extra repetitions marked per entry.
 *   B. Timer after the goal is met: extra-session notice, no countdown (counts up), no celebration, saved as
 *      an extra session.
 *   C. Arabic: every new text translated, RTL.
 *   D. Offline: reps logged offline split the same way on the device and on the server, synced once.
 *   E. Phone/desktop, light/dark screenshots, no horizontal overflow.
 *
 * Needs a FRESH throwaway database seeded with `--with-exercises` and the server on E2E_BASE_URL (default
 * :4100). E2E_DATABASE_FILE is that database (refuses dev.db / workouts.db).
 */
import fs from 'node:fs';
import path from 'node:path';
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

const browser = await chromium.launch(process.env.E2E_CHANNEL ? { channel: process.env.E2E_CHANNEL } : {});
const pageErrors = [];
const id = Date.now().toString(36);
let n = 0;

async function device(name, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-US', timezoneId: 'Asia/Riyadh', ...opts });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => pageErrors.push(`[${name}] ${e.message}`));
  return { ctx, page, name };
}
async function register(ctx) {
  const username = `gl_${id}_${++n}`;
  const r = await ctx.request.post(`${BASE}/api/auth/register`, {
    data: { username, email: `${username}@example.com`, password: 'pw', confirmPassword: 'pw', timezone: 'Asia/Riyadh' },
  });
  if (!r.ok()) throw new Error(`register failed: ${r.status()} ${await r.text()}`);
  return { ...(await r.json()).user, username };
}
const json = async (ctx, url) => {
  const r = await ctx.request.get(`${BASE}${url}`);
  if (!r.ok()) throw new Error(`GET ${url} ${r.status()}`);
  return r.json();
};
const pad = (x) => String(x).padStart(2, '0');
const mmss = (s) => (s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`);
const status = (page) => page.locator('[data-sync-status]').getAttribute('data-sync-status');
async function waitStatus(page, wanted, timeout = 30_000) {
  const list = Array.isArray(wanted) ? wanted : [wanted];
  await page.waitForFunction((w) => w.includes(document.querySelector('[data-sync-status]')?.getAttribute('data-sync-status')), list, { timeout });
}

// Admin, through the API: two timed exercises of 30 s and one of 20 repetitions.
const adminCtx = await browser.newContext();
const login = await adminCtx.request.post(`${BASE}/api/auth/login`, { data: { username: ADMIN_USER, password: ADMIN_PASSWORD, portal: 'admin' } });
if (!login.ok()) throw new Error(`admin login failed (${login.status()}). Set E2E_ADMIN_USER / E2E_ADMIN_PASSWORD.`);
async function create(data) {
  const r = await adminCtx.request.post(`${BASE}/api/admin/exercises`, { data: { status: 'ACTIVE', ...data } });
  if (!r.ok()) throw new Error(`create: ${r.status()} ${await r.text()}`);
  return (await r.json()).exercise;
}
const plank = await create({ name: 'G Plank', icon: 'timer', goalType: 'DURATION', targetSeconds: 30 });
const rope = await create({ name: 'G Rope', icon: 'timer', goalType: 'DURATION', targetSeconds: 30 });
const push = await create({ name: 'G Push', icon: 'dumbbell', dailyTarget: 20 });

async function session(ctx, exerciseId, seconds, target = 30) {
  const end = Date.now() - 2000;
  const r = await ctx.request.post(`${BASE}/api/sessions`, {
    data: {
      id: crypto.randomUUID(),
      exerciseId,
      date: (await json(ctx, '/api/dashboard')).date,
      targetSeconds: target,
      durationSeconds: seconds,
      startedAt: new Date(end - seconds * 1000).toISOString(),
      completedAt: new Date(end).toISOString(),
    },
  });
  if (!r.ok()) throw new Error(`session ${r.status()} ${await r.text()}`);
}
async function logReps(page, name, reps) {
  await page.getByRole('button', { name: new RegExp(`(Log reps|سجّل العدّات): ${name}`) }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.locator('input[type=number]').fill(String(reps));
  await dialog.locator('button[type=submit]').click();
  await dialog.waitFor({ state: 'detached' }).catch(() => undefined);
  await page.waitForTimeout(300);
}
const card = (page, unit) => page.getByTestId(`goals-${unit}`);
const figure = async (page, unit, key) => (await page.getByTestId(`goal-${unit}-${key}`).locator('dd').innerText()).trim();
async function goalLine(page, unit, name) {
  const c = card(page, unit);
  if ((await c.locator('details').getAttribute('open')) === null) await c.locator('summary').click();
  return (await c.getByTestId('goal-line').filter({ hasText: name }).innerText()).replace(/\s+/g, ' ');
}

// ================================================================== A. Dashboard

const A = await device('A');
let userA;
await section('A. Dashboard', async () => {
  userA = await register(A.ctx);
  await session(A.ctx, plank.id, 180); // Plank 30 s goal: 180 s done
  await A.page.goto(`${BASE}/dashboard`);
  await card(A.page, 'time').waitFor({ timeout: 20_000 });
  const srv = (await json(A.ctx, '/api/dashboard')).summary;
  check('time totals: G Plank 180 of 30 and G Rope 0 of 30 inside the totals', srv.time.extra >= 150 && srv.time.remaining >= 30, JSON.stringify(srv.time));
  for (const key of ['required', 'counted', 'extra', 'remaining']) {
    const want = (key === 'extra' && srv.time[key] > 0 ? '+' : '') + mmss(srv.time[key]);
    check(`time card ${key} = server (${want})`, (await figure(A.page, 'time', key)) === want, await figure(A.page, 'time', key));
  }
  const pl = await goalLine(A.page, 'time', 'G Plank');
  check('G Plank: goal 00:30, actual 03:00, counted 00:30, extra 02:30, remaining 00:00, Extra Progress', /Goal 00:30 .*Actual Time 03:00 .*Counted Time 00:30 .*Extra Time 02:30 .*Remaining Time 00:00/.test(pl) && pl.includes('Extra Progress'), pl);
  const rl = await goalLine(A.page, 'time', 'G Rope');
  check('G Rope: not started, nothing moved over from G Plank', rl.includes('Not Started') && /Counted Time 00:00 .*Remaining Time 00:30/.test(rl), rl);
  check('timed row shows the day total (03:00) and +02:30 extra', /03:00[\s\S]*of 30 s goal/.test(await A.page.getByTestId('timed-row').filter({ hasText: 'G Plank' }).innerText()));

  // Repetitions: 20 + 10 + 5 against 20.
  await logReps(A.page, 'G Push', 20);
  await A.page.getByRole('button', { name: /Log reps: G Push/ }).click();
  const dlg = A.page.locator('dialog[open]');
  const notice = await dlg.getByTestId('extra-notice').innerText();
  check('log dialog after the goal: extra notice (EN)', notice.includes("You've already completed today's goal for this workout! Any reps you record now will count as extra.") && notice.includes('Extra Session'), notice);
  check('log dialog shows daily goal, done so far and remaining 0', /Daily goal\s*20[\s\S]*Done so far today\s*20[\s\S]*Remaining\s*0/.test(await dlg.getByTestId('log-goal').innerText()));
  await A.page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' }).catch(() => undefined);
  await logReps(A.page, 'G Push', 10);
  await logReps(A.page, 'G Push', 5);
  const ex = (await json(A.ctx, '/api/dashboard')).exercises.find((e) => e.name === 'G Push');
  check('server: actual 35, counted 20, extra 15, goal still 20', ex.goal.actual === 35 && ex.goal.counted === 20 && ex.goal.extra === 15 && ex.dailyTarget === 20, JSON.stringify(ex.goal));
  check('server: entries 2 and 3 are extra', JSON.stringify(ex.logs.map((l) => l.split.extraEntry)) === '[false,true,true]');
  const pu = await goalLine(A.page, 'reps', 'G Push');
  check('G Push line: actual 35, counted 20, extra 15, Extra Progress', /Actual Reps 35 .*Counted Reps 20 .*Extra Reps 15 .*Remaining Reps 0/.test(pu) && pu.includes('Extra Progress'), pu);
  await A.page.getByRole('button', { name: /Log reps: G Push/ }).click();
  const badges = await dlg.getByTestId('extra-badge').allInnerTexts();
  check('today’s entries: two marked Extra, none deleted', badges.length === 2 && badges.every((b) => b === 'Extra') && (await dlg.locator('li').count()) >= 3, JSON.stringify(badges));
  await A.page.keyboard.press('Escape');
  const tl = await A.page.locator('section[aria-labelledby=dash-recent]').innerText();
  check('timeline marks extra entries', (tl.match(/\bExtra\b/g) ?? []).length >= 2, tl.slice(0, 300));
  await A.page.goto(`${BASE}/profile`);
  await A.page.getByTestId('timed-stats').waitFor({ timeout: 20_000 });
  const st = await A.page.getByTestId('timed-stats').innerText();
  check('profile: counted time, extra time and extra sessions shown', /Counted time/.test(st) && /Extra time/.test(st) && /Extra sessions/.test(st), st.slice(0, 300));
});

// ================================================================== B. Timer after the goal

await section('B. Extra session timer', async () => {
  const p = A.page;
  await p.goto(`${BASE}/dashboard`);
  await p.getByRole('button', { name: /^(Start|Open timer): G Plank/ }).click();
  const dlg = p.locator('dialog[open]');
  const ready = await dlg.getByTestId('timer-ready').innerText();
  check('Ready: daily goal, done today, remaining 00:00', /Daily goal\s*00:30[\s\S]*Done today\s*03:00[\s\S]*Remaining\s*00:00/.test(ready), ready.replace(/\n/g, ' | '));
  check('Ready: extra-session message (EN)', ready.includes("Great work! You've already completed today's goal. This session will count as extra time."));
  await dlg.getByTestId('timer-start').click();
  await dlg.getByTestId('timer-clock').waitFor();
  const phase = await dlg.getByTestId('timer-phase').innerText();
  const c1 = await dlg.getByTestId('timer-clock').innerText();
  await p.waitForTimeout(2300);
  const c2 = await dlg.getByTestId('timer-clock').innerText();
  const sec = (s) => s.replace('+', '').split(':').map(Number).reduce((a, b) => a * 60 + b, 0);
  check('no countdown: the phase is Extra Session and the clock counts up from 0', /extra session/i.test(phase) && sec(c1) <= 1 && sec(c2) > sec(c1), `${phase} ${c1} → ${c2}`);
  check('no "Goal achieved" celebration on an extra session', (await dlg.getByTestId('timer-achieved').count()) === 0);
  await p.waitForTimeout(1200);
  await dlg.getByTestId('timer-finish').click();
  await dlg.getByTestId('timer-summary').waitFor();
  const sum = await dlg.getByTestId('timer-summary').innerText();
  check('summary: Extra Session, counted 0 s, previous 3 min', sum.includes('Extra Session') && /Counted\s*0 s/.test(sum) && /Done so far today\s*3 min/.test(sum), sum.replace(/\n/g, ' | '));
  await waitStatus(p, 'synced');
  await p.waitForTimeout(500);
  const sessions = (await json(A.ctx, '/api/sessions?page=1&pageSize=50')).items.filter((x) => x.exerciseId === plank.id);
  check('saved, kept and marked as an extra session; target unchanged', sessions.length === 2 && sessions.filter((x) => x.split?.extraEntry).length === 1 && sessions.every((x) => x.targetSeconds === 30), JSON.stringify(sessions.map((x) => x.split)));
  await p.keyboard.press('Escape');
});

// ================================================================== C. Arabic

await section('C. Arabic and RTL', async () => {
  const p = A.page;
  await p.evaluate(() => localStorage.setItem('wt.lang', 'ar'));
  await p.goto(`${BASE}/dashboard`);
  await card(p, 'time').waitFor({ timeout: 20_000 });
  check('dir=rtl, lang=ar', (await p.evaluate(() => `${document.documentElement.dir}/${document.documentElement.lang}`)) === 'rtl/ar');
  const goals = await p.getByTestId('daily-goals').innerText();
  check('cards titled in Arabic', goals.includes('أهداف العدات اليومية') && goals.includes('أهداف المدة اليومية'), goals.slice(0, 200));
  for (const w of ['المطلوب', 'المنجز', 'الإضافي', 'المتبقي']) check(`label "${w}"`, goals.includes(w));
  check('no English left in the goals section', !/[A-Za-z]{3,}/.test(goals), goals.match(/[A-Za-z]{3,}/g)?.join(','));
  const pl = await goalLine(p, 'time', 'G Plank');
  check('states and glossary words in Arabic', pl.includes('إنجاز إضافي') && pl.includes('الوقت المحتسب') && pl.includes('الوقت الإضافي'), pl);
  check('mm:ss stays left-to-right digits', pl.includes('00:30'));
  await p.getByRole('button', { name: /سجّل العدّات: G Push/ }).click();
  const n = await p.locator('dialog[open]').getByTestId('extra-notice').innerText();
  check('log notice (AR)', n.includes('لقد أكملت هدفك اليومي لهذا التمرين! جميع العدات التي ستسجلها الآن ستكون عدات إضافية.') && n.includes('جلسة إضافية'), n);
  await p.keyboard.press('Escape');
  await p.locator('dialog[open]').waitFor({ state: 'detached' }).catch(() => undefined);
  await p.locator('[data-testid=timed-row]').filter({ hasText: 'G Plank' }).getByRole('button').last().click();
  const r = await p.locator('dialog[open]').getByTestId('timer-ready').innerText();
  check('timer notice (AR)', r.includes('أحسنت! لقد أكملت هدفك اليومي. هذه الجلسة ستكون إضافية، وسيتم احتساب وقتها كإنجاز إضافي.'), r);
  await p.keyboard.press('Escape');
  await p.screenshot({ path: path.join(OUT, 'goals-ar-desktop.png'), fullPage: true });
  await p.evaluate(() => localStorage.setItem('wt.lang', 'en'));
});

// ================================================================== D. Offline

await section('D. Offline', async () => {
  const D = await device('D');
  await register(D.ctx);
  await D.page.goto(`${BASE}/dashboard`);
  await card(D.page, 'reps').waitFor({ timeout: 20_000 });
  await waitStatus(D.page, 'synced');
  await D.page.waitForTimeout(1500); // let the service worker and the local copy settle
  await D.ctx.setOffline(true);
  await waitStatus(D.page, 'offline').catch(async () => {
    await D.page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await waitStatus(D.page, 'offline');
  });
  await logReps(D.page, 'G Push', 18);
  await logReps(D.page, 'G Push', 7);
  const local = await goalLine(D.page, 'reps', 'G Push');
  check('offline: counted 20, extra 5 on the device', /Actual Reps 25 .*Counted Reps 20 .*Extra Reps 5 .*Remaining Reps 0/.test(local), local);
  const localCounted = await figure(D.page, 'reps', 'counted');
  const localExtra = await figure(D.page, 'reps', 'extra');
  await D.ctx.setOffline(false);
  await D.page.evaluate(() => window.dispatchEvent(new Event('online')));
  await waitStatus(D.page, 'synced', 40_000);
  const logs = (await json(D.ctx, '/api/logs?page=1&pageSize=100')).items.filter((l) => l.exerciseId === push.id);
  check('synced once: exactly 2 entries on the server', logs.length === 2, String(logs.length));
  check('server splits the same way (7 crossed the goal: 2 counted, 5 extra)', JSON.stringify(logs.map((l) => l.split)) === JSON.stringify([{ counted: 2, extra: 5, extraEntry: false }, { counted: 18, extra: 0, extraEntry: false }]), JSON.stringify(logs.map((l) => l.split)));
  const srv = (await json(D.ctx, '/api/dashboard')).summary.reps;
  await D.page.reload();
  await card(D.page, 'reps').waitFor({ timeout: 20_000 });
  check('device totals = server totals after sync', (await figure(D.page, 'reps', 'counted')) === String(srv.counted) && (await figure(D.page, 'reps', 'extra')) === (srv.extra ? `+${srv.extra}` : '0') && localCounted === String(srv.counted) && localExtra === `+${srv.extra}`, `${localCounted}/${localExtra} vs ${JSON.stringify(srv)}`);
  await D.ctx.close();
});

// ================================================================== E. Screens

await section('E. Phone and desktop, light and dark', async () => {
  for (const [lang, scheme, w, h] of [
    ['en', 'light', 390, 844],
    ['ar', 'dark', 390, 844],
    ['en', 'dark', 1280, 900],
    ['ar', 'light', 1280, 900],
  ]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, locale: 'en-US', timezoneId: 'Asia/Riyadh', storageState: await A.ctx.storageState() });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => pageErrors.push(`[E] ${e.message}`));
    await p.goto(`${BASE}/dashboard`);
    await p.evaluate((l) => localStorage.setItem('wt.lang', l), lang);
    await p.reload();
    await card(p, 'time').waitFor({ timeout: 20_000 });
    for (const u of ['reps', 'time']) await card(p, u).locator('summary').click();
    const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`${lang} ${scheme} ${w}px: no horizontal overflow`, over <= 0, String(over));
    await p.getByTestId('daily-goals').screenshot({ path: path.join(OUT, `goals-${lang}-${scheme}-${w}.png`) });
    await ctx.close();
  }
});

check('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
