# Offline use and sync

The app keeps working without a connection to the home server. Workouts logged offline are kept on the
device and sent to the server automatically when it can be reached again. This document explains how
that works, what its limits are, and how to set it up and test it.

Everything stays on the local network: no cloud service, no port forwarding, no public certificate
authority. The server's SQLite database remains the source of truth.

Contents:

1. [Architecture](#1-architecture)
2. [Local database (IndexedDB)](#2-local-database-indexeddb)
3. [The operation queue](#3-the-operation-queue)
4. [Idempotency (no duplicates)](#4-idempotency-no-duplicates)
5. [Conflict policy](#5-conflict-policy)
6. [Signing in while offline](#6-signing-in-while-offline)
7. [Two-way sync](#7-two-way-sync)
8. [Reset statistics and deleted accounts](#8-reset-statistics-and-deleted-accounts)
9. [Local HTTPS (required for offline use on phones)](#9-local-https-required-for-offline-use-on-phones)
10. [Installing the app on Android and iPhone](#10-installing-the-app-on-android-and-iphone)
11. [Browser limits](#11-browser-limits)
12. [Diagnosing and recovering sync problems](#12-diagnosing-and-recovering-sync-problems)
13. [Running and testing](#13-running-and-testing)

---

## 1. Architecture

```
 Browser / installed app                                   Home server (Express + SQLite)
 ┌──────────────────────────────────────────────┐          ┌─────────────────────────────┐
 │ React pages ──► repo.ts ──► LocalStore        │          │ /api/sync/bootstrap          │
 │   (no network code)          │  IndexedDB     │          │ /api/sync/logs   (paged)     │
 │                              │  wt-user-<id>  │  push    │ /api/sync/push   (≤ 50 ops)  │
 │                    SyncEngine ├───────────────┼─────────►│   SyncOperation (idempotency)│
 │   health probe, backoff,     │◄──────────────┼──────────┤ /api/sync/pull?cursor=n      │
 │   one tab at a time          │  pull         │          │   SyncChange (change feed)   │
 │                                               │          └─────────────────────────────┘
 │ Service worker: app shell only, never /api    │
 └──────────────────────────────────────────────┘
```

- **The service worker** (`client/pwa/sw.template.js`, built into `dist/sw.js`) caches only the app
  itself: HTML, JavaScript, CSS, fonts, icons and the manifest. It **never** intercepts `/api/*`, so no
  personal data, admin data or session ever lands in the Cache Storage.
  - Page navigations are **cache-first**: the cached app opens at once, whatever the server is doing.
    The network is used only when no copy of the app is cached yet (first visit), with a 3.5-second
    timeout, then `offline.html`. New versions arrive as a new service worker (section 1, "Updates").
  - Built assets, whose file names contain a content hash, are cache-first.
  - Each build gets a new cache version, and older `wt-shell-*` caches are deleted when the new version
    takes over.
- **The data** lives in IndexedDB, one database per account (section 2). The pages ask `repo.ts` for
  data. While this account's local copy is complete, `repo.ts` answers from it: the dashboard, the
  statistics and the history are computed on the device with the same definitions as the server
  (`client/src/offline/queries.ts`, `rules.ts`). Writes go to the queue first.
- **The sync engine** (`client/src/offline/sync.ts`) is separate from the UI. It sends the queue, pulls
  changes, and reports its state to the status indicator in the header.
- **Nothing on screen waits for the server.** Three things are kept apart:
  1. loading the app (service worker cache);
  2. reading this account's data (IndexedDB, `repo.ts`);
  3. talking to the server (`api/client.ts`, sync engine).

  Every API request has a time limit (15 s by default, 8 s for "who am I?", 20 s for sync requests,
  4 s for the health probe). That matters because a PC that is switched off, or a phone on another
  network, usually doesn't *refuse* the connection: it never answers at all, and without a limit a
  request waits for minutes.
- **Updates.** A new build changes `sw.js`. The browser checks for it on every page load and when the
  app returns to the foreground, plus hourly. The new version installs next to the old one, and the
  app shows **Update**. The queue and the local data are in IndexedDB, which an update never touches.
- **The server** checks everything again: ownership, dates, availability, versions. The client's own
  checks are only for quick feedback.

## 2. Local database (IndexedDB)

| Database | Contents |
|---|---|
| `wt-global` | `kv`: the last signed-in USER identity (id, username, email, time zone, role; never a password or token) and a "sign-out pending" flag |
| `wt-user-<userId>` | Everything belonging to one account. Another account on the same browser gets its own database, so data never mixes |

Stores in `wt-user-<id>` (`DB_VERSION = 2`, `client/src/offline/store.ts`):

| Store | Key | Indexes | Holds |
|---|---|---|---|
| `logs` | `id` | `date`, `exercise_date` [exerciseId, date] | Rep logs **as the server last confirmed them** (`version`, `entryType`, dates) |
| `exercises` | `id` | | Published exercises with their status and target history (needed to judge availability and targets on past days) |
| `snapshots` | `key` | | Per-day target snapshots from the server |
| `sessions` | `id` | | Timed sessions as the server last confirmed them (added in version 2; the upgrade only adds this store) |
| `queue` | `operationId` | `seq` (unique), `status`, `entityId` | Unsent operations (section 3) |
| `meta` | `key` | | Sync cursor, statistics generation, last sync time, "bootstrap complete" flag, account details |

- What the app shows = the server copy + the queue replayed on top of it. The `logs` store is never
  edited by the queue, so an operation can always be dropped or re-applied cleanly.
- Every change is one IndexedDB transaction. An entry is written to the queue **before** the UI says
  "saved".
- Schema upgrades go through `DB_VERSION` and the `upgrade` callback. An older tab that blocks an
  upgrade gets a clear message ("close the other tab and reload") instead of hanging.
- **Quota.** The app asks for persistent storage (`navigator.storage.persist()`). A full disk surfaces
  as `STORAGE_FULL` in the save error, and nothing is half-written.
- **Unavailable storage** (for example some private-browsing modes). The app says it only works while
  connected, and keeps working online.
- `localStorage` holds preferences (language, theme) and the **running timer** of each account
  (`wt-timer-<userId>`: exercise, goal, time already done that day when it started, `startedAt`, last
  seen). A finished session goes into the queue like any other change; the timer entry is removed only
  after that save succeeded. A timer saved by an older version has no "time already done" and counts
  down the whole goal, as before.
- **Daily goals offline.** Required / counted / extra / remaining are never stored. The device computes
  them from its local copy (entries still in the queue included) with `client/src/lib/progress.ts`, the
  same file the server uses, so the numbers match once the queue has synced. Which entry is extra is
  decided by creation order, which the queue preserves.

## 3. The operation queue

Supported operations: `log.create` (today's or a past day's entry), `log.update` (reps, note, date,
exercise) and `log.delete`. Notes are part of create and update.

Every operation stores:

| Field | Meaning |
|---|---|
| `operationId` | Random UUID, the idempotency key on the server |
| `userId` | Owner on this device. **Never sent**: the server takes the owner from the session cookie |
| `entityType`, `entityId` | `log` and the log's id. New logs get their UUID on the device |
| `operationType`, `payload` | What to do. Updates also carry `baseVersion`, the version they were made on |
| `seq` | Order of creation (operations on one entry are applied in order) |
| `generation` | Statistics generation when it was made (section 8) |
| `createdAt`, `updatedAt` | Timestamps |
| `status` | `pending` → `syncing` → removed, or `failed` (will retry), `conflict` or `rejected` (needs the user) |
| `retryCount`, `lastError` | Diagnostics |
| `result` | The server's answer when it needs a decision |

Rules:

- An operation is deleted from the queue **only** after the server confirms it (`applied`), or after
  the user decides on a conflict or a refusal.
- The queue survives closing the app, reloading, restarting the phone and updating the app. The test
  suite checks the update case explicitly.
- Operations go in batches of up to 50, in order. When one operation is not applied, only **later
  operations on the same entry** wait (`BLOCKED`); every other entry continues. One bad entry never
  blocks the rest.
- Edits on top of an unsent create are folded into it before sending, so the server sees one complete
  entry.
- Nothing is ever dropped automatically.

## 4. Idempotency (no duplicates)

- The server records every processed operation in `SyncOperation (userId, operationId)` together with
  its result, in the same transaction as the change itself.
- A repeated operation (lost response, retry, second tab, app killed mid-sync) gets the stored result
  back and is **not** applied again.
- New logs are created with the id chosen on the device. Re-sending the same create can never produce a
  second row. A reused id belonging to someone else is refused (`ID_TAKEN`).
- Tested: same operation sent twice; connection cut after the server saved but before the answer
  arrived; app closed in the middle of a sync; temporary failures with many pending operations.

## 5. Conflict policy

Rep logs are **never merged and never silently overwritten**.

- **Two devices log the same exercise:** both entries are kept. They are separate workouts, and the
  day's total is their sum.
- **Same entry edited on two devices:** every log has a `version`, incremented on each edit. An offline
  edit carries the version it was made on. If the server's version has moved on, the edit comes back as
  `VERSION_MISMATCH` and nothing is changed.
- **Edited on one device, deleted on another:** `DELETED_ON_SERVER`.
- **Made before a statistics reset elsewhere:** `STALE_GENERATION` (section 8).

A conflict appears in the header indicator (red) and in **Sync status**, showing the server's value next
to this device's. The user chooses:

- **Keep the server's:** drops this device's change.
- **Keep mine:** re-sends the change on top of the current server version, on purpose. If the server
  deleted the entry, "keep mine" creates it again.

**Refused operations** are permanent errors, shown with the reason. The user can discard them. Examples:

- the exercise was archived or was not available on that day;
- a future date;
- a day before the account existed;
- invalid reps.

Admin changes to the catalogue arrive with the next pull. A target changed while a device was offline
applies from that day on, and the logs already made are kept as they were.

## 6. Signing in while offline

- The session stays in the `httpOnly` cookie. JavaScript can't read it, and it's never copied into
  IndexedDB or the queue. No password is stored anywhere on the device.
- After a successful online sign-in, the account's public identity is cached in `wt-global`. When the
  server is unreachable, the app opens with that identity for up to **30 days** since it was last
  confirmed, and shows a notice that it is offline, with the time of the last sync.
- **Opening the app never waits for the server.** The cached identity is read from IndexedDB, and the
  app opens with it straight away. The server is asked at the same time (`/api/auth/me`, 8-second
  limit). Its answer can confirm the session, end it ("sign in again", nothing is deleted), or switch
  to another account, in which case everything on screen from the previous account is dropped first.
  Without a cached identity (first sign-in, admin), the app waits for that answer and then shows the
  sign-in page.
- **Admin pages are never available offline**, and an admin identity is never cached.
- **Session expired or revoked:**
  - the server answers `401` with the reason;
  - the device keeps all of its data and the queue, and sends nothing;
  - the sign-in page says "sign in again to sync";
  - after signing in, sync continues where it stopped.
  
  If the browser already dropped an expired cookie, the app still recognises the situation from the
  cached identity.
- **Account deleted on the server:**
  - the server answers `ACCOUNT_DELETED`;
  - the device deletes that account's local database and signs out;
  - nothing is sent;
  - the data cannot come back.
- **Explicit sign-out:**
  - nothing pending: the account's local copy is deleted;
  - changes still unsent: the copy is kept, so a later sign-in to the same account can send them.
  
  Signing out while offline also ends the server session as soon as the server is reachable again.
- **Switching accounts on one browser:** each account has its own database, and the cached query data
  is cleared on every identity change.

## 7. Two-way sync

- **Pull:**
  - The first time, `/api/sync/bootstrap` sends the account and the catalogue, and the logs follow in
    pages of 500 (`/api/sync/logs`).
  - After that, `/api/sync/pull?cursor=n` sends up to 200 changes at a time from the server's change
    feed (`SyncChange.seq`, assigned by the database, so device clocks never matter), until
    `hasMore` is false.
  - A change row only names what changed, and the pull sends the entity's current state.
  - If a reset happened, or the cursor doesn't match, the server answers `resync` and the device
    reloads its copy from the bootstrap. The queue is kept.
- **Push:** `POST /api/sync/push {operations}`, answered per operation with `applied`, `conflict`,
  `rejected` or `retry`.
- **When it runs:**
  - when the app opens and after sign-in;
  - on the browser's `online` event;
  - when the tab or app becomes visible again;
  - when Android reports a network change (`navigator.connection`, where supported);
  - right after every local change;
  - every 2 minutes while open;
  - when the user taps **Sync now**.
- **Reachability** is decided by a real request to `/api/health` with a 4-second timeout, not by
  `navigator.onLine`, which only says that some network exists.
- **Errors:**
  - Temporary (no connection, timeout, `429`, `5xx`, storage hiccups): retried with exponential backoff
    from 2 seconds up to 5 minutes, with "full jitter" so several phones don't all retry at once.
  - Permanent (`rejected`, conflicts): wait for the user and are never retried blindly.
  - `401`/`403`: stop syncing until the user signs in again.
- **Tabs:** only one tab per account syncs at a time (Web Locks). The others hear about changes over a
  `BroadcastChannel`.
- **Background Sync:** not used. It's missing on iOS and Firefox, and an app that relies on it would
  lose sync there. Changes sync when the app is next opened or comes back to the foreground.

## 8. Reset statistics and deleted accounts

- Each account has a **statistics generation** (`User.syncGeneration`), incremented by "Reset All
  Statistics". Every queued operation records the generation it was made in.
- **Reset on another device** while this one holds unsent entries: those entries come back as
  `STALE_GENERATION` and are not applied, so old workouts cannot reappear after a reset. They are shown
  so the user can decide. "Keep mine" re-sends them, on purpose, in the new generation.
- **Reset on this device:** the reset response carries the new generation. The device drops its own
  pending operations from before the reset and clears its local logs.
- **What a reset keeps:** the account, the published exercises and all settings. Only workout records
  and the statistics computed from them are removed.
- **Timed sessions** follow the same rules: `session.create` / `session.delete` operations carry the
  generation, and a session finished offline before a reset elsewhere comes back as `STALE_GENERATION`
  for the user to keep or drop. The session id is a UUID made on the device, so a re-sent session is
  stored once.
- **Sign-out and an expired session** keep pending sessions and an unfinished timer on the device; they
  sync after the next sign-in to the same account.
- **Account deleted by an admin:** covered in section 6. Its unfinished timer is removed together with
  its local database, whether the deletion is noticed by the sync engine or by the sign-in check when
  the app is opened.

## 9. Local HTTPS (required for offline use on phones)

Browsers only allow a service worker, and so offline use and installing the app, in a **secure
context**:

- `https://…`
- `http://localhost` on the server computer itself

`start.bat` serves the app over real HTTPS by default: **Caddy** listens on port 443 with a certificate
from a local certificate authority created by **mkcert**, and forwards to the app, which then listens on
`127.0.0.1` only. Phones open `https://192.168.x.x` (no port) and see no warning once they trust the local
CA. Nothing goes to the internet.

Setup, the Android/iPhone steps for trusting the CA, IP changes, renewal, the firewall and
troubleshooting are all in **[docs/en/https.md](../en/https.md)**. In short:

1. Install mkcert and Caddy once (`winget install --id FiloSottile.mkcert -e` and
   `winget install --id CaddyServer.Caddy -e`).
2. Run `start.bat`. It creates the CA and the certificate, starts the app and Caddy, and checks HTTPS.
3. Set the network profile to **Private** and run `firewall-allow.bat` (allows TCP 443 only).
4. Install `certs/phone/workout-rootCA.crt` on each phone as a **CA certificate**. Never copy
   `rootCA-key.pem`.

With `HTTPS_MODE=off` the app is plain `http://192.168.x.x:3000` as before: it works normally **online**
on phones, but cannot be installed or opened without a connection.

## 10. Installing the app on Android and iPhone

Open the **HTTPS** address (section 9) once while connected. Sign in, and wait until the indicator says
**Synced**, so the device has its copy.

- **Android (Chrome):** menu ⋮ → *Install app* (or *Add to Home screen*). The app opens full-screen
  with its own icon.
- **iPhone / iPad (Safari):** Share button → *Add to Home Screen*. Only Safari can install web apps on
  iOS. After that, open it from the icon, not from a Safari tab: iOS keeps separate storage for the
  installed app and for Safari.
- **Windows / macOS (Chrome or Edge):** the install icon at the end of the address bar, or menu → *Apps
  → Install*.

After that, the app opens offline. To check, turn on airplane mode, open the app and log a set: the
header shows **Offline** and a pending count. Turn the connection back on and it changes to **Synced**.

**Updates:** when a new version is installed on the server, the app downloads it in the background and
shows "A new version of the app is ready" with an **Update now** button. It never switches in the middle
of an entry, and unsent changes are kept across the update.

## 11. Browser limits

- **Secure context:** offline use needs HTTPS with a trusted certificate, or `localhost` (section 9). On
  plain `http://<LAN IP>` the app is online-only.
- **iOS / Safari:**
  - The installed app and Safari have separate storage, so sign in inside the installed app.
  - Safari may delete website data for a site that hasn't been used for about 7 days of browser use.
    This applies to Safari tabs, not to apps added to the Home Screen. Unsent entries live only on the
    device until they sync, so open the app while connected now and then.
  - There is no Background Sync: changes sync when the app is opened or brought to the front.
- **Android / Chrome:**
  - Storage is normally kept; persistent storage is requested.
  - "Clear data" for the site, or uninstalling the installed app, deletes everything that has not
    synced yet.
- **Private / incognito windows:** storage is wiped when the window closes, and some browsers don't
  allow IndexedDB there at all. The app then says it works only while connected.
- **Low storage:** saving shows a "storage full" error instead of pretending to succeed.
- **Several tabs:** fine. One syncs, the others follow. An old tab can block a database upgrade until
  it's closed, and the app says so.
- **Device clock:** never used to order changes; the server's sequence numbers are. The device's date
  only decides which day "today" is for a new entry, in the account's time zone, and the server checks
  it again (no future days).

## 12. Diagnosing and recovering sync problems

Click the indicator in the header to open **Sync status**. It shows the state, the last successful sync,
the number of waiting changes, the last error and every item that needs a decision. **Sync now** retries
immediately.

| What you see | Meaning | What to do |
|---|---|---|
| **Offline**, with a number | The server can't be reached, and the number of changes kept on the device | Nothing, it syncs by itself. If you're at home, check the Wi-Fi and that the server is running (`status.bat`) |
| **Pending** stays | Reachable, but sending keeps failing temporarily | Open Sync status and look at the error. Check `logs/server.log` on the server |
| **Error**, plus a conflict card | The same entry was changed elsewhere, or the statistics were reset | Choose **Keep the server's** or **Keep mine** |
| **Error**, plus "refused" | The server will never accept this change (archived exercise, invalid day, …) | Read the reason and **Discard my change**. Re-enter it differently if needed |
| Sign-in page: "Sign in again to sync" | The session expired or was revoked | Sign in again. The kept changes then sync |
| Signed out, local data gone | The account was deleted by an admin | — |
| "This browser does not allow the app to store data" | No IndexedDB (private mode, policy) | Use a normal window. The app still works online |
| "Not finished downloading your data" | The first sync didn't complete | Connect once until **Synced** |

**For developers** (DevTools → Application):

- *Service workers* and *Cache storage* (`wt-shell-<version>`) for the app shell.
- *IndexedDB → wt-user-<id> → queue* for unsent operations, with `status`, `retryCount`, `lastError` and
  `result`.
- On the server, `SyncOperation` records what was processed. A replayed `operationId` returns that
  stored result.

Recovery never needs deleting data. Removing a stuck service worker (*Unregister*) is safe, because the
data lives in IndexedDB, not in the service worker. **Don't use "Clear site data" while changes are
pending**: it deletes them.

## 13. Running and testing

**Normal use:** `start.bat` / `stop.bat` as described in the README. Stopping never touches the
database. HTTPS is optional (section 9). The server still binds `0.0.0.0` with the LAN-only filter.

**Development:** `npm run dev`. The service worker is **not** registered in dev mode (Vite), so offline
behaviour is tested against a build.

**Automated tests:**

```bash
npm test                      # 198 API tests, including sync, idempotency, conflicts and generations
npm run test:e2e              # 27 browser checks: flows, roles, phone/desktop, LTR/RTL
npm run test:e2e:offline      # 66 browser checks: offline-first scenarios A–G
npm run test:e2e:unreachable  # 28 browser checks: server stopped, hanging, restarts (H1–H7)
```

The browser tests need a **throwaway** server with a fresh database, never the real one. The offline
test edits its database directly (to make an account older for past-day tests), and creates and deletes
accounts:

```bash
cd server
DATABASE_URL="file:./offline-e2e.db" npx prisma migrate deploy
DATABASE_URL="file:./offline-e2e.db" npx tsx --env-file=.env prisma/seed.ts --with-exercises
npm run build -w client && npm run build
NODE_ENV=test DATABASE_URL="file:./offline-e2e.db" PORT=4100 CLIENT_ORIGIN=http://localhost:4100 node --env-file=.env dist/src/index.js
# in another terminal, from the repository root:
E2E_DATABASE_FILE=server/prisma/offline-e2e.db npm run test:e2e:offline
E2E_CHANNEL=msedge E2E_DATABASE_FILE=server/prisma/offline-e2e.db npm run test:e2e:offline   # same, in Microsoft Edge
E2E_DATABASE_FILE=server/prisma/offline-e2e.db npm run test:e2e:unreachable   # starts its own proxy on port 4200
```

- `NODE_ENV=test` only raises the registration rate limit, since each run creates about ten accounts.
- The test refuses to run against a file named `dev.db` or `workouts.db`.
- It runs on `http://localhost`, which counts as a secure context, so the service worker behaves as it
  would over HTTPS.

What `offline.e2e.mjs` covers (real Chromium, real server, network cut with Playwright's offline mode):

- **A. PWA:**
  - manifest and icons; service worker active and controlling;
  - app shell cached, and no `/api` responses in the cache;
  - one IndexedDB database per account, and no data in `localStorage`;
  - full reload of the dashboard, profile and an unknown URL while offline;
  - an app update while a change is waiting: the queue survives, then syncs;
  - IndexedDB blocked: the app works online and says so.
- **B. Offline workouts:** log online, cut the connection, log several, close the page, reopen offline,
  data is still there, reconnect, everything synced, no duplicates, local figures equal the server's.
- **C. Repeats:**
  - response lost after the server saved it;
  - the same operation twice;
  - app closed mid-sync;
  - temporary `503`s;
  - one change refused (exercise archived) while the others apply, and the refused one is shown, not
    dropped.
- **D. Conflicts:**
  - two devices logging the same exercise (two entries kept);
  - an admin target change while offline;
  - the same entry edited on two devices (detected, server not overwritten, then "Keep mine");
  - edited here and deleted there.
- **E. Accounts:**
  - opening offline after a sign-in; no admin pages offline;
  - session ended while offline (asked to sign in again, nothing sent, synced after sign-in);
  - switching accounts without mixing data;
  - account deleted on the server while the device was offline.
- **F. Past days:**
  - several exercises and several entries of one exercise on a past day, offline;
  - future day refused; availability checked for the day;
  - today unaffected; synced with the right date; statistics by workout date, on the server and on
    the device.
- **G. Reset:**
  - reset on another device while changes were pending (old entries don't come back, conflict shown);
  - reset on this device with something pending;
  - account and exercises kept; statistics zero.

What `unreachable.e2e.mjs` covers. A small TCP proxy sits between the browser and the server and
switches between **up**, **down** (connection refused: server stopped) and **hang** (connection accepted,
never answered: PC off, other network). It uses a persistent browser profile that is closed and
relaunched:

- **H1.** First visit online: the service worker takes control, the first entry syncs.
- **H2.** Server hanging. The dashboard can be used in under 5 s, with the last synced figures. The
  status goes to *Offline*, and the notice gives the last sync time. An entry is logged locally, the
  Progress page fully renders, and nothing is sent.
- **H3.** Browser closed and relaunched, still hanging: the app opens, and the entry and the queue are
  still there.
- **H4.** Server stopped (refused): the app opens, and another entry is queued.
- **H5.** Server back, app resumed: everything syncs with no duplicates, and the queue is empty.
- **H6.** The server saves a push but the answer never arrives. The app gives up after 20 s instead of
  staying "syncing", and the resend is not duplicated.
- **H7.** The network flaps five times while entries are logged, then the server comes back with no
  user action. The engine's own retry syncs every entry exactly once.

**Not covered by automated tests**, and to be checked by hand on the real devices:

- Real Android phones and iPhones: installation, the iOS certificate trust steps, Safari's storage
  behaviour, airplane mode.
- HTTPS in a browser with the private CA. The listener and certificates were checked with `curl` and
  `openssl verify`; the browser tests run on `localhost`.
- Firefox and Safari/WebKit engines.

**Manual checklist on a phone:**

1. Install the CA (section 9, [https.md, Android](../en/https.md#6-trust-the-ca-on-android)), open `https://<server IP>`, sign in, and wait for **Synced**.
2. Install the app (section 10). Close it.
3. Turn on airplane mode. Open the app from its icon: the dashboard shows, and the header says
   **Offline**.
4. Log two sets and one previous-day workout. The header shows **3** waiting.
5. Close the app completely and reopen it, still offline: the entries are still there.
6. Turn airplane mode off and bring the app to the front: within seconds the header says **Synced**.
   Check on the computer that the entries are there once, with the right dates.

**Timed sessions and the timer** are covered by `e2e/timed-icons.e2e.mjs` (`npm run test:e2e:timed`,
see the README). To try them by hand on a phone, start a timed exercise, lock the screen for a minute
and unlock it: the time is computed from when it started, so it is still right. The timer does **not**
count in the background or notify you at the goal while the app is closed or the phone is locked.
