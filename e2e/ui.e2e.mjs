/**
 * Browser end-to-end check: registration, logging, stats, RBAC, first admin login (no forced password change),
 * and responsive/RTL layout (phone 390px + desktop 1280px, English + Arabic, light + dark).
 *
 * Needs a FRESH database seeded with `--with-exercises` and the admin still on its seed
 * password (see README → "End-to-end browser test"). Screenshots go to e2e/screenshots/.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:4100';
const OUT = fileURLToPath(new URL('./screenshots/', import.meta.url));
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, extra = '') => {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};

const browser = await chromium.launch();
const errors = [];
function watch(page, tag) {
  page.on('console', (m) => m.type() === 'error' && errors.push(`[${tag}] ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`[${tag}] pageerror ${e.message}`));
}

const id = Date.now().toString(36);
const user = `علي e2e ${id}`; // mixed Arabic/English name with spaces
const pass = '1'; // any non-empty password is accepted, even a single digit

// ---------- Desktop: register, log, edit, profile ----------
const desk = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en-US', timezoneId: 'Asia/Riyadh' });
const p = await desk.newPage();
watch(p, 'desktop');

await p.goto(`${BASE}/register`);
// client-side validation
await p.getByRole('button', { name: 'Create account' }).click();
check('register: empty form shows validation', (await p.getByText('This field is required.').count()) >= 3);
await p.getByLabel('Username').fill(user);
await p.getByLabel('Email').fill(`e2e_${id}@example.com`);
await p.getByLabel('Password', { exact: true }).fill(pass);
await p.getByLabel('Confirm password').fill('different1');
await p.getByRole('button', { name: 'Create account' }).click();
check('register: mismatch caught', await p.getByText('Passwords do not match.').isVisible());
await p.getByLabel('Confirm password').fill(pass);
await p.getByRole('button', { name: 'Create account' }).click();
await p.waitForURL('**/dashboard');
check('register → /dashboard', p.url().endsWith('/dashboard'));
await p.getByRole('button', { name: /Log reps: Push-ups/ }).waitFor();
await p.screenshot({ path: `${OUT}01-desktop-dashboard-empty.png`, fullPage: true });

const card = p.getByRole('button', { name: /Log reps: Push-ups/ });
// The Wave row (§8): the numbers sit beside the "+ Log" button, so read the whole row.
const row = p.locator('li').filter({ has: card });
await card.click();
const dialog = p.locator('dialog[open]');
await dialog.getByRole('button', { name: 'Save progress' }).click();
check('log modal: empty reps rejected', await dialog.getByText('This field is required.').isVisible());
await dialog.getByLabel('Reps completed').fill('12');
await dialog.getByLabel(/Note/).fill('morning set');
await p.screenshot({ path: `${OUT}02-desktop-log-modal.png` });
await dialog.getByRole('button', { name: 'Save progress' }).click();
await p.getByText('12 reps saved for Push-ups.').waitFor();
check('log saved toast', true);
await p.waitForTimeout(300);
const cardText = await row.innerText();
check('row shows 12 completed of 20 target', /\n12\n/.test(cardText) && cardText.includes('of 20 target'), cardText.replace(/\n/g, ' | '));

await card.click();
await dialog.getByLabel('Reps completed').fill('10');
await dialog.getByRole('button', { name: 'Save progress' }).click();
await p.getByText('10 reps saved for Push-ups.').waitFor();
await p.waitForTimeout(300);
const card2 = await row.innerText();
check('two logs summed to 22, not capped (✦ +2 extra chip)', /\n22\n/.test(card2) && card2.includes('+2 extra'), card2.replace(/\n/g, ' | '));

// Edit the first (oldest) entry: 12 -> 5 => 15, back to In progress
await card.click();
await dialog.getByRole('button', { name: 'Edit entry' }).first().click();
const editInput = dialog.getByRole('spinbutton', { name: 'Reps completed' }).last();
await editInput.fill('5');
await dialog.getByRole('button', { name: 'Save', exact: true }).click();
await p.getByText('Entry updated.').waitFor();
await p.waitForTimeout(300);
await p.screenshot({ path: `${OUT}03-desktop-modal-entries.png` });
await dialog.getByRole('button', { name: 'Cancel' }).first().click();
const card3 = await row.innerText();
check('edit recalculates (15, chip gone while in progress)', /\n15\n/.test(card3) && !card3.includes('extra') && !card3.includes('Done'), card3.replace(/\n/g, ' | '));

// Squats log
await p.getByRole('button', { name: /Log reps: Squats/ }).click();
await dialog.getByLabel('Reps completed').fill('30');
await dialog.getByRole('button', { name: 'Save progress' }).click();
await p.getByText('30 reps saved for Squats.').waitFor();
await p.waitForTimeout(400);
await p.screenshot({ path: `${OUT}04-desktop-dashboard-progress.png`, fullPage: true });

// Profile
await p.getByRole('link', { name: 'Progress' }).first().click();
await p.waitForURL('**/profile');
await p.getByText('Total reps').filter({ visible: true }).first().waitFor();
await p.waitForTimeout(800);
const profileText = await p.locator('main').innerText();
check('profile total reps 45', /Total reps\s*\n\s*45/.test(profileText));
check('profile exercise table present', profileText.includes('Exercise history') && profileText.includes('Squats'));
await p.screenshot({ path: `${OUT}05-desktop-profile.png`, fullPage: true });

// User blocked from admin area
await p.goto(`${BASE}/admin/exercises`);
await p.waitForTimeout(500);
check('user redirected away from /admin/exercises', p.url().endsWith('/dashboard'), p.url());
const apiStatus = await p.evaluate(() => fetch('/api/admin/overview').then((r) => r.status));
check('user gets 403 from admin API', apiStatus === 403, String(apiStatus));

// ---------- Phone + Arabic + dark ----------
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ar', colorScheme: 'dark' });
const m = await phone.newPage();
watch(m, 'phone');
await m.goto(`${BASE}/login`);
const dir = await m.evaluate(() => document.documentElement.dir);
check('arabic browser → RTL by default', dir === 'rtl', dir);
await m.screenshot({ path: `${OUT}06-phone-login-ar.png` });
await m.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill(user);
await m.getByLabel('كلمة المرور').fill(pass);
await m.getByRole('button', { name: 'تسجيل الدخول' }).click();
await m.waitForURL('**/dashboard');
await m.getByRole('button', { name: /: Push-ups/ }).first().waitFor();
await m.waitForTimeout(300);
await m.screenshot({ path: `${OUT}07-phone-dashboard-ar-dark.png`, fullPage: true });
const overflow = await m.evaluate((w) => document.documentElement.scrollWidth - w, m.viewportSize().width) // a phone widens innerWidth to fit overflow, so compare with the real screen;
check('phone dashboard: no horizontal overflow', overflow <= 0, `overflow=${overflow}`);
await m.getByRole('button', { name: /Push-ups/ }).click();
await m.waitForTimeout(300);
await m.screenshot({ path: `${OUT}08-phone-log-modal-ar.png` });
await m.keyboard.press('Escape');
// The phone navigation lives in the sidebar drawer (The Wave §5).
await m.getByRole('button', { name: 'القائمة' }).click();
await m.getByRole('link', { name: 'التقدم' }).last().click();
await m.waitForURL('**/profile');
await m.getByText('إجمالي العدّات').filter({ visible: true }).first().waitFor();
await m.waitForTimeout(800);
await m.screenshot({ path: `${OUT}09-phone-profile-ar-dark.png`, fullPage: true });
const overflow2 = await m.evaluate((w) => document.documentElement.scrollWidth - w, m.viewportSize().width) // a phone widens innerWidth to fit overflow, so compare with the real screen;
check('phone profile: no horizontal page overflow', overflow2 <= 0, `overflow=${overflow2}`);
// switch to English + light
await m.getByRole('button', { name: 'القائمة' }).click();
await m.getByRole('button', { name: 'English' }).click();
await m.waitForTimeout(200);
check('language toggle → LTR', (await m.evaluate(() => document.documentElement.dir)) === 'ltr');

// ---------- Admin ----------
const adm = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en-US' });
const a = await adm.newPage();
watch(a, 'admin');
await a.goto(`${BASE}/login`);
await a.getByLabel('Username or email').fill('admin');
await a.getByLabel('Password').fill('admin');
await a.getByRole('button', { name: 'Sign in' }).click();
await a.getByText('Administrators must use the admin sign-in page.').waitFor({ timeout: 5000 }).then(() => check('admin on user portal rejected', true), () => check('admin on user portal rejected', false));
await a.goto(`${BASE}/admin/login`);
await a.getByLabel('Username or email').fill('admin');
await a.getByLabel('Password').fill('admin');
await a.getByRole('button', { name: 'Sign in' }).click();
await a.waitForURL('**/admin/dashboard');
check('first admin login → straight to /admin/dashboard (no forced change)', true);
const overview = await a.evaluate(() => fetch('/api/admin/overview').then((r) => r.status));
check('admin API open right after sign-in', overview === 200, String(overview));
await a.goto(`${BASE}/change-password`);
await a.waitForURL('**/admin/dashboard');
check('old /change-password link just goes home', true);
await a.getByText('Registered users').waitFor();
await a.waitForTimeout(300);
await a.screenshot({ path: `${OUT}10-admin-overview.png`, fullPage: true });

await a.getByRole('link', { name: 'Exercises' }).first().click();
await a.waitForURL('**/admin/exercises');
await a.getByRole('button', { name: 'Add exercise' }).first().click();
const ad = a.locator('dialog[open]');
await ad.getByLabel('Exercise name').fill('Lunges');
await ad.getByLabel('Daily target (reps)').fill('24');
await ad.getByRole('button', { name: 'Save' }).click();
await a.getByText('Exercise published.').waitFor();
check('admin added exercise', true);
// change target of Push-ups
const pushRow = a.locator('li', { hasText: 'Push-ups' });
await pushRow.getByRole('button', { name: 'Edit' }).click();
await ad.getByLabel('Daily target (reps)').fill('25');
await a.waitForTimeout(200);
await a.screenshot({ path: `${OUT}11-admin-edit-exercise.png` });
await ad.getByRole('button', { name: 'Save' }).click();
await a.getByText('Exercise updated.').waitFor();
await a.waitForTimeout(300);
await a.screenshot({ path: `${OUT}12-admin-exercises.png`, fullPage: true });

// User sees new target applied today
await p.goto(`${BASE}/dashboard`);
await p.getByText('Lunges').filter({ visible: true }).first().waitFor();
const push = await p.locator('li').filter({ has: p.getByRole('button', { name: /Log reps: Push-ups/ }) }).innerText();
check('user sees updated target 25 and new exercise', push.includes('of 25 target'), push.replace(/\n/g, ' | '));

// Deactivate Squats → disappears from dashboard, history kept
await a.locator('li', { hasText: 'Squats' }).getByRole('button', { name: 'Deactivate' }).click();
await a.getByText('Exercise updated.').filter({ visible: true }).first().waitFor();
await p.reload();
await p.getByText('Lunges').filter({ visible: true }).first().waitFor();
// The dashboard opens from this device's copy first; the change arrives with the next sync.
await p.locator('[data-sync-status="synced"]').waitFor({ timeout: 20_000 });
await p.waitForTimeout(300);
check('deactivated exercise hidden from dashboard', (await p.getByRole('button', { name: /Log reps: Squats/ }).count()) === 0);
await p.goto(`${BASE}/profile`);
await p.getByText('Exercise history').waitFor();
await p.waitForTimeout(500);
check('history kept after deactivation', (await p.locator('table').first().innerText()).includes('Squats'));

await a.getByRole('link', { name: 'Users' }).first().click();
await a.getByText(user, { exact: true }).waitFor();
check('admin users list shows new user', true);
await a.screenshot({ path: `${OUT}13-admin-users.png`, fullPage: true });

// admin phone layout
await a.setViewportSize({ width: 390, height: 844 });
await a.goto(`${BASE}/admin/exercises`);
await a.getByText('Lunges').waitFor();
await a.screenshot({ path: `${OUT}14-phone-admin-exercises.png`, fullPage: true });
const overflow3 = await a.evaluate((w) => document.documentElement.scrollWidth - w, a.viewportSize().width) // a phone widens innerWidth to fit overflow, so compare with the real screen;
check('phone admin: no horizontal overflow', overflow3 <= 0, `overflow=${overflow3}`);

// logout
await p.getByRole('button', { name: 'Sign out' }).click();
await p.waitForURL('**/login');
const me = await p.evaluate(() => fetch('/api/auth/me').then((r) => r.json()));
check('logout clears session', me.user === null);

await browser.close();
console.log(results.join('\n'));
// 403s are expected: they are the rejections this script provokes on purpose.
const unexpected = errors.filter((e) => !e.includes('status of 403'));
console.log(`\nunexpected console errors: ${unexpected.length}`);
for (const e of unexpected) console.log('  ' + e);
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed || unexpected.length ? 1 : 0);
