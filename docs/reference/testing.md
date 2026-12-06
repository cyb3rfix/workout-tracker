# Tests

Developer reference. The overview is in [Development](../en/development.md#tests).

## API tests

```bash
npm test               # API tests (Vitest + Supertest) against an isolated test database (server/prisma/test.db)
```

The API suite covers Unicode usernames (Arabic, English, mixed, spaces, digits, symbols and emoji accepted and stored as typed; sign-in with Arabic and mixed names; blank, hidden/control-character and email-shaped names rejected; duplicates detected across case, spacing, width and Arabic diacritics; profile rename; admin list and search), account deletion (admin only, admins protected, no orphan records, sessions and sign-in blocked, other users untouched), the password policy (`1`, `a`, `12`, `1234`, a single space, Arabic and symbols accepted for registration, sign-in, change and admin reset; only empty and over-128 rejected; direct access with no forced change; salted argon2id storage; existing hashes still valid; passwords never logged), backdated logging (yesterday and older days, several exercises and batches per day, today untouched, correct days in history and charts, future and pre-account days refused, availability and target as they were on that day, editing and deleting past entries with stats following, no access to other users' entries, reset and legacy data), statistics reset (own data only, a forged `userId` rejected, account and exercises kept, logging afterwards), registration, the admin/admin login with direct access, user login, users blocked from every admin endpoint, adding exercises, target changes that leave the past untouched, several logs per day and their sums, history kept after deactivation and deletion, IDOR protection on logs, the accuracy of every statistic, validation, rate limiting, CSRF and tampered cookies.

## End-to-end browser test

`e2e/ui.e2e.mjs` drives Chromium through the real app:

- registering and logging reps; editing an entry and seeing the totals update;
- the profile page;
- a user blocked from admin pages;
- the first admin login going straight to the dashboard (no forced password change);
- registering and signing in with a one-digit password;
- adding an exercise and changing a target;
- deactivating an exercise while its history is kept;
- logging out.

It also checks the **responsive layout**: it opens the app at 390 px (phone) and 1280 px (desktop), in English/LTR and Arabic/RTL, in light and dark themes. It verifies that no page scrolls horizontally and saves screenshots to `e2e/screenshots/`.

It needs a fresh database where the admin still has its initial password:

```bash
npx playwright install chromium                 # first time only
cd server
DATABASE_URL="file:./e2e.db" npx prisma migrate deploy
DATABASE_URL="file:./e2e.db" npx tsx --env-file=.env prisma/seed.ts --with-exercises
npm run build -w client && npm run build
DATABASE_URL="file:./e2e.db" PORT=4100 CLIENT_ORIGIN=http://localhost:4100 node --env-file=.env dist/src/index.js
# in another terminal, from the repository root:
npm run test:e2e
```

(On Windows PowerShell, set the variables with `$env:DATABASE_URL="file:./e2e.db"` and so on.)

## Offline-first browser test

`e2e/offline.e2e.mjs` (`npm run test:e2e:offline`) runs 66 checks covering installing, offline reloads, the queue, idempotency, conflicts, offline sign-in, backdated entries and reset. It needs its own throwaway server started with `NODE_ENV=test`, and `E2E_DATABASE_FILE` pointing at that server's database. Instructions and the list of scenarios are in [offline-sync.md §13](offline-sync.md#13-running-and-testing).

## Exercise icons and logo link test

`e2e/icons-nav.e2e.mjs` (`npm run test:e2e:icons`) needs a fresh throwaway server like the UI test, plus `E2E_DATABASE_FILE` for its old-data check. It runs 47 checks:
- it creates one exercise per icon, edits and reloads them, and checks the icon on every page;
- it checks how old and unknown icon keys are handled, and the picker on a phone in EN/AR and light/dark;
- it checks that the logo leads USER, ADMIN and signed-out visitors to the right page.

## Daily goals test

`e2e/goals.e2e.mjs` (`npm run test:e2e:goals`) has the same requirements. It checks the dashboard numbers against the server (Plank 180 s / Rope 0 of 30 s each; push-ups 20 + 10 + 5 of 20), the extra notices in the log dialog and the timer, that an extra session counts up and is saved as extra, the Arabic texts and RTL, reps logged offline being split the same way on the device and on the server and synced once, and phone/desktop in light and dark without horizontal overflow (screenshots in `e2e/screenshots/goals-*.png`).

## Custom icons and timed workouts test

`e2e/timed-icons.e2e.mjs` (`npm run test:e2e:timed`) needs a fresh throwaway server seeded with `--with-exercises`, and `E2E_DATABASE_FILE` pointing at its database (it refuses `dev.db`). It runs 68 checks:
- icons: upload with preview, appears and is selected without a reload, used by an exercise and seen by a USER; wrong content, oversized file and unsafe SVG refused or cleaned; USER cannot upload; no paths in the API; a broken image falls back; deleting an icon in use asks for a replacement and keeps the exercise;
- timer: duration validation in the admin form and edit pre-fill; Ready without auto-start, Countdown, Goal achieved, Overtime without a cap, reload, double *Finish*, early finish, interrupted (away / clock moved back), one timer at a time, the same session sent twice, profile statistics kept apart from reps;
- offline: finishing offline and syncing once, a pending session across an expired session and a sign-out, a reset on another device, account deletion clearing the timer; Arabic/RTL, dark theme and phone width.
