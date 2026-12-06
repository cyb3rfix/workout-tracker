/**
 * Browser test for exercise icons and the logo link:
 *  - an admin creates one exercise per icon, the choice survives a reload, shows on every page that displays the
 *    exercise, can be changed in the edit form, and old/unknown stored keys fall back without errors;
 *  - the icon picker on a phone (EN/AR, light/dark) has no horizontal overflow;
 *  - the Workout Tracker logo/name leads to the right dashboard for USER and ADMIN, and to the sign-in page when
 *    signed out — client-side, without redirect loops.
 *
 * Needs a FRESH database seeded with `--with-exercises`, the server on E2E_BASE_URL (default :4100), and
 *   E2E_DATABASE_FILE  the throwaway SQLite file that server uses (only for the old/unknown-key check).
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:4100';
const DB_FILE = process.env.E2E_DATABASE_FILE;
if (DB_FILE && /(^|[\\/])(dev|workouts)\.db$/i.test(DB_FILE)) throw new Error('Refusing to run against a real database file.');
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

// The icon catalogue and its English labels, read from the client sources so the test follows them.
const iconSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/ExerciseIcon.tsx'), 'utf8');
const block = iconSrc.slice(iconSrc.indexOf('export const EXERCISE_ICONS = {'), iconSrc.indexOf('} satisfies Record<string, IconComponent>'));
const KEYS = [...block.matchAll(/^\s+'?([a-z-]+)'?:/gm)].map((m) => m[1]);
const msgSrc = fs.readFileSync(path.join(ROOT, 'client/src/i18n/messages.ts'), 'utf8');
const enSrc = msgSrc.slice(0, msgSrc.indexOf('const ar'));
const LABEL = Object.fromEntries([...enSrc.matchAll(/^\s+'icon\.([a-z-]+)': '(.*)',$/gm)].map((m) => [m[1], m[2]]));

const results = [];
const check = (name, ok, extra = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
const errors = [];
const watch = (page, tag) => {
  page.on('console', (m) => m.type() === 'error' && errors.push(`[${tag}] ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`[${tag}] pageerror ${e.message}`));
};

check(`catalogue: ${KEYS.length} icons, each with an English label`, KEYS.length >= 30 && KEYS.every((k) => LABEL[k]), KEYS.filter((k) => !LABEL[k]).join(','));

const browser = await chromium.launch();
const id = Date.now().toString(36);
const nameFor = (i, key) => `Icon ${String(i).padStart(2, '0')} ${key}`;

// ---------- Admin: one exercise per icon ----------
const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-US' });
const a = await adminCtx.newPage();
watch(a, 'admin');
await a.goto(`${BASE}/admin/login`);
await a.getByLabel('Username or email').fill(env.SEED_ADMIN_USERNAME || 'admin');
await a.getByLabel('Password').fill(env.SEED_ADMIN_PASSWORD || 'admin');
await a.getByRole('button', { name: 'Sign in' }).click();
await a.waitForURL('**/admin/dashboard');
await a.goto(`${BASE}/admin/exercises`);
const dlg = a.locator('dialog[open]');
// Click the visible tile (the radio itself is visually hidden), as a user would.
const pick = (d, label) => d.locator('label', { has: d.page().getByRole('radio', { name: label, exact: true }) }).click();

const created = [];
for (const [i, key] of KEYS.entries()) {
  await a.getByRole('button', { name: 'Add exercise' }).first().click();
  await dlg.getByLabel('Exercise name').fill(nameFor(i, key));
  await dlg.getByLabel('Daily target (reps)').fill('5');
  await pick(dlg, LABEL[key]);
  const preview = await dlg.getByText('Selected icon').locator('..').innerText();
  if (!preview.includes(LABEL[key])) check(`picker preview follows the choice (${key})`, false, preview);
  await dlg.getByRole('button', { name: 'Save' }).click();
  await dlg.waitFor({ state: 'detached' });
  created.push(key);
}
check(`admin created ${created.length} exercises, one per icon`, created.length === KEYS.length);

await a.reload();
await a.getByRole('heading', { name: nameFor(KEYS.length - 1, KEYS.at(-1)) }).waitFor();
const rowIcon = async (i, key) =>
  a.locator('li', { hasText: `Icon ${String(i).padStart(2, '0')} ` }).locator('[data-icon]').first().getAttribute('data-icon');
const wrongAdmin = [];
for (const [i, key] of KEYS.entries()) if ((await rowIcon(i, key)) !== key) wrongAdmin.push(key);
check('after reload, every admin row shows the chosen icon', wrongAdmin.length === 0, wrongAdmin.join(','));

// Edit: the saved icon is preselected, can be changed, and the change is kept.
const pushIdx = KEYS.indexOf('push-up');
const pushRow = a.locator('li', { hasText: `Icon ${String(pushIdx).padStart(2, '0')} ` });
await pushRow.getByRole('button', { name: 'Edit' }).click();
check('edit form: saved icon is preselected', await dlg.getByRole('radio', { name: 'Push-ups', exact: true }).isChecked());
await pick(dlg, 'Plank');
await pick(dlg, 'Burpees'); // change of mind before saving
await a.screenshot({ path: `${OUT}icons-01-desktop-edit.png` });
await dlg.getByRole('button', { name: 'Save' }).click();
await dlg.waitFor({ state: 'detached' });
await a.reload();
await pushRow.locator('[data-icon]').first().waitFor();
check('edited icon saved (last choice wins)', (await pushRow.locator('[data-icon]').first().getAttribute('data-icon')) === 'burpee');
await pushRow.getByRole('button', { name: 'Edit' }).click();
check('edit form reopens with the new icon', await dlg.getByRole('radio', { name: 'Burpees', exact: true }).isChecked());
await dlg.getByRole('radio', { name: 'Burpees', exact: true }).focus();
await a.keyboard.press('ArrowRight');
const next = LABEL[KEYS[KEYS.indexOf('burpee') + 1]];
const kb = dlg.getByRole('radio', { name: next, exact: true });
check(`keyboard: arrow key moves to the next icon (${next})`, (await kb.isChecked()) && (await kb.evaluate((el) => el === document.activeElement)));
check('keyboard: preview follows', (await dlg.getByText('Selected icon').locator('..').innerText()).includes(next));
await dlg.getByRole('button', { name: 'Cancel' }).click();

// ---------- Old / unknown stored keys ----------
if (DB_FILE) {
  const db = new DatabaseSync(DB_FILE);
  db.prepare("UPDATE Exercise SET icon = 'legacy-unknown' WHERE name = 'Sit-ups'").run();
  db.prepare("UPDATE Exercise SET icon = 'arm' WHERE name = 'Pull-ups'").run();
  db.close();
  await a.reload();
  const sit = a.locator('li', { hasText: 'Sit-ups' }).filter({ hasNotText: 'Icon ' });
  check('unknown stored key renders the default icon', (await sit.locator('[data-icon]').first().getAttribute('data-icon')) === 'dumbbell');
  check('original key still renders as before', (await a.locator('li', { hasText: 'Pull-ups' }).locator('[data-icon]').first().getAttribute('data-icon')) === 'arm');
  await sit.getByRole('button', { name: 'Edit' }).click();
  check('edit form for unknown key: no tile forced on', (await dlg.locator('input[type=radio]:checked').count()) === 0);
  await dlg.getByLabel('Daily target (reps)').fill('16');
  await dlg.getByRole('button', { name: 'Save' }).click();
  await dlg.waitFor({ state: 'detached' });
  const after = new DatabaseSync(DB_FILE);
  const row = after.prepare("SELECT icon, dailyTarget FROM Exercise WHERE name = 'Sit-ups'").get();
  after.close();
  check('editing another field leaves the stored key untouched', row.icon === 'legacy-unknown' && row.dailyTarget === 16, JSON.stringify(row));
} else {
  check('old/unknown keys (SKIPPED: set E2E_DATABASE_FILE)', true);
}

// ---------- User: icons everywhere the exercise is shown ----------
const userCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-US', timezoneId: 'Asia/Riyadh' });
const r = await userCtx.request.post(`${BASE}/api/auth/register`, {
  data: { username: `icons_${id}`, email: `icons_${id}@example.com`, password: 'pass1234', confirmPassword: 'pass1234' },
});
check('user registered', r.ok(), String(r.status()));
const u = await userCtx.newPage();
watch(u, 'user');
await u.goto(`${BASE}/dashboard`);
await u.getByRole('button', { name: /Log reps: Icon 00 / }).waitFor();
const expected = Object.fromEntries(KEYS.map((k, i) => [nameFor(i, k), k]));
expected[nameFor(pushIdx, 'push-up')] = 'burpee';
const wrongDash = [];
for (const [name, key] of Object.entries(expected)) {
  const got = await u.locator('li').filter({ has: u.getByRole('button', { name: new RegExp(`Log reps: ${name}\\b`) }) }).locator('[data-icon]').first().getAttribute('data-icon');
  if (got !== key) wrongDash.push(`${name}=${got}`);
}
check('dashboard cards show each chosen icon', wrongDash.length === 0, wrongDash.join(', '));
if (DB_FILE) {
  const sitIcon = await u.locator('li').filter({ has: u.getByRole('button', { name: /Log reps: Sit-ups/ }) }).locator('[data-icon]').first().getAttribute('data-icon');
  check('dashboard: unknown key falls back to the default icon', sitIcon === 'dumbbell');
}

// Log against one exercise: the log dialog and progress page carry the same icon (the timeline uses colour dots).
const plankName = nameFor(KEYS.indexOf('plank'), 'plank');
await u.getByRole('button', { name: new RegExp(`Log reps: ${plankName}\\b`) }).click();
const ud = u.locator('dialog[open]');
check('log dialog shows the icon', (await ud.locator('[data-icon]').first().getAttribute('data-icon')) === 'plank');
await ud.getByLabel('Reps completed').fill('5');
await ud.getByRole('button', { name: 'Save progress' }).click();
await ud.waitFor({ state: 'detached' });
await u.getByText('Timeline').waitFor();
await u.goto(`${BASE}/profile`);
await u.getByText(plankName).filter({ visible: true }).first().waitFor();
check('progress page shows the icon', (await u.locator('[data-icon="plank"]').count()) >= 1);

// ---------- Picker on a phone: EN/AR × light/dark ----------
const adminState = await adminCtx.storageState();
for (const lang of ['en', 'ar']) {
  for (const theme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, storageState: adminState, colorScheme: theme, isMobile: true, hasTouch: true });
    await ctx.addInitScript(([l, t]) => {
      localStorage.setItem('wt.lang', l);
      localStorage.setItem('wt.theme', t);
    }, [lang, theme]);
    const p = await ctx.newPage();
    watch(p, `picker-${lang}-${theme}`);
    await p.goto(`${BASE}/admin/exercises`);
    await p.locator('button', { hasText: lang === 'ar' ? 'إضافة تمرين' : 'Add exercise' }).first().click();
    const d = p.locator('dialog[open]');
    await d.locator('input[type=radio]').first().waitFor({ state: 'attached' });
    const ov = await d.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const bad = [...el.querySelectorAll('label')].filter((l) => {
        const b = l.getBoundingClientRect();
        return b.left < box.left - 1 || b.right > box.right + 1;
      }).length;
      return { bad, doc: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    });
    const svgs = await d.locator('[data-icon] svg').count();
    check(`phone picker ${lang}/${theme}: ${svgs} icons drawn, nothing outside the dialog`, ov.bad === 0 && ov.doc <= 0 && svgs >= KEYS.length + 1, JSON.stringify(ov));
    await d.locator('label', { has: p.locator('input[value="push-up"]') }).click(); // a selected tile in the shot
    check(`phone picker ${lang}/${theme}: tap selects`, (await d.locator('input[type=radio]:checked').count()) === 1);
    await d.locator('fieldset').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await p.waitForTimeout(250);
    await p.screenshot({ path: `${OUT}icons-02-phone-picker-${lang}-${theme}.png` });
    await ctx.close();
  }
}

// ---------- Logo / name → the right dashboard ----------
const brand = (p) => p.getByRole('link', { name: /Workout Tracker home/ });
async function clickHome(p, from, target, how = 'link') {
  await p.goto(`${BASE}${from}`);
  await brand(p).first().waitFor();
  await p.evaluate(() => (window.__noReload = true));
  if (how === 'mark') await brand(p).first().locator('svg').click();
  else if (how === 'name') await brand(p).first().getByText('Workout').click();
  else if (how === 'keyboard') {
    await brand(p).first().focus();
    await p.keyboard.press('Enter');
  } else await brand(p).first().click();
  await p.waitForURL(`**${target}`, { timeout: 5000 }).catch(() => {});
  await p.waitForTimeout(600); // a loop would keep moving the URL
  const ok = new URL(p.url()).pathname === target && (await p.evaluate(() => window.__noReload === true));
  check(`${from} → logo (${how}) → ${target}, no reload`, ok, p.url());
}
for (const from of ['/profile', '/dashboard']) await clickHome(u, from, '/dashboard');
await clickHome(u, '/profile', '/dashboard', 'mark');
await clickHome(u, '/profile', '/dashboard', 'name');
await clickHome(u, '/profile', '/dashboard', 'keyboard');
for (const from of ['/admin/exercises', '/admin/users', '/admin/profile', '/admin/dashboard']) await clickHome(a, from, '/admin/dashboard');
await clickHome(a, '/admin/users', '/admin/dashboard', 'mark');
check('user logo link points to /dashboard', (await brand(u).first().getAttribute('href')) === '/dashboard');
check('admin logo link points to /admin/dashboard', (await brand(a).first().getAttribute('href')) === '/admin/dashboard');

// Phone: the name is visually hidden but the mark is still the same link.
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await userCtx.storageState(), isMobile: true, hasTouch: true });
const ph = await phone.newPage();
watch(ph, 'phone');
await clickHome(ph, '/profile', '/dashboard', 'mark');
await phone.close();

// Arabic: same link, localised accessible name.
const arCtx = await browser.newContext({ viewport: { width: 1280, height: 860 }, storageState: await userCtx.storageState() });
await arCtx.addInitScript(() => localStorage.setItem('wt.lang', 'ar'));
const arP = await arCtx.newPage();
await arP.goto(`${BASE}/profile`);
const arLink = arP.getByRole('link', { name: 'الصفحة الرئيسية لمتتبع التمارين' });
await arLink.click();
await arP.waitForURL('**/dashboard');
check('Arabic: logo link → /dashboard', new URL(arP.url()).pathname === '/dashboard');
await arCtx.close();

// Signed out: never a protected page.
const guest = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en-US' });
const g = await guest.newPage();
watch(g, 'guest');
for (const [from, target] of [['/login', '/login'], ['/register', '/login'], ['/admin/login', '/admin/login']]) {
  await g.goto(`${BASE}${from}`);
  await g.getByRole('link', { name: /Workout Tracker home/ }).first().waitFor();
  const hrefs = await g.getByRole('link', { name: /Workout Tracker home/ }).evaluateAll((els) => els.map((e) => e.getAttribute('href')));
  check(`signed out on ${from}: logo links only to ${target}`, hrefs.length >= 1 && hrefs.every((h) => h === target), hrefs.join(','));
  await g.getByRole('link', { name: /Workout Tracker home/ }).first().click();
  await g.waitForTimeout(500);
  check(`signed out on ${from}: click stays public (${target})`, new URL(g.url()).pathname === target, g.url());
}
await guest.close();

// The logo does not swallow clicks meant for the header controls next to it.
await u.goto(`${BASE}/profile`);
await u.getByRole('link', { name: 'Today' }).first().click();
await u.waitForURL('**/dashboard');
check('header nav next to the logo still works', true);

await browser.close();
console.log(results.join('\n'));
const unexpected = errors.filter((e) => !e.includes('status of 401'));
console.log(`\nunexpected console errors: ${unexpected.length}`);
for (const e of unexpected) console.log('  ' + e);
const failed = results.filter((x) => x.startsWith('FAIL')).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed || unexpected.length ? 1 : 0);
