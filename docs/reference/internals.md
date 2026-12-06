# Internals: data model, rules and statistics

Developer reference. For installing and running the app, start at the [documentation index](../README.md).

Contents: [Data model](#data-model) · [Accounts and statistics](#accounts-and-statistics) · [Daily goals](#daily-goals-required-counted-extra-and-remaining) · [Statistics definitions](#statistics-definitions) · [Security notes](#security-notes) · [Switching to PostgreSQL](#switching-to-postgresql)

## API routes and pages

| Path | Who |
|------|-----|
| `/login`, `/register` | Users (public registration always creates a `USER`) |
| `/admin/login` | Admins |
| `/dashboard`, `/profile`, `/settings` | `USER` |
| `/admin/dashboard`, `/admin/exercises`, `/admin/users`, `/admin/profile` | `ADMIN` |

The admin account is created only by the seed script (`server/prisma/seed.ts`), and only if no admin exists. No HTTP endpoint can produce an `ADMIN`: the registration schema is strict, so an extra `role` field is rejected. Passwords are stored as argon2id hashes.

## Data model

```
User ─┬─< RepLog >── Exercise ──< ExerciseTargetHistory
      └─< DailyExerciseTarget >──┘
```

| Table | Purpose | Key constraints |
|-------|---------|-----------------|
| `User` | Accounts with `role` (`USER`/`ADMIN`), argon2id `passwordHash`, `timezone`, `tokenVersion` | `username` as typed, unique `usernameKey` (normalized comparison key), unique `email` (stored lowercase) |
| `Exercise` | Name, description, `goalType` (`REPS` or `DURATION`, default `REPS`), `dailyTarget`, `targetSeconds` (duration goal), `status` (`ACTIVE`/`INACTIVE`/`ARCHIVED`), `availableFrom`, icon, `deletedAt` (soft delete), created/updated timestamps | name unique (case-insensitive, checked by the API); DB `CHECK` that the target is > 0 |
| `ExerciseTargetHistory` | Every change of an exercise's target (audit trail shown to admins); also gives the target in force on a past day | |
| `ExerciseStatusHistory` | Every status an exercise has had (`ACTIVE`/`INACTIVE`/`ARCHIVED`) and when; decides which exercises could be logged on a past day | DB `CHECK` on the status |
| `DailyExerciseTarget` | Snapshot of the target that applied to a user on a given day for an exercise | unique `(userId, exerciseId, date)` |
| `DurationSession` | One finished timed session: `targetSeconds` (the goal when it started), `durationSeconds`, `extraSeconds`, `goalAchieved`, `startedAt`/`completedAt`, `date`, `entryType`. The `id` is a UUID made on the device | DB `CHECK`s: seconds 1–86 400, extra ≥ 0; deleting the user deletes them, an exercise with sessions can only be archived |
| `CustomIcon` | An admin-uploaded icon: Arabic and English name, the cleaned image bytes (`data`), `mimeType`, size and dimensions, `sha256` | unique `sha256`; DB `CHECK` on the type and size; stored in the database, never as a file path |
| `RepLog` | One entry of reps: `reps`, optional `note`, `date` (the workout day, `YYYY-MM-DD` in the user's time zone), `entryType` (`NORMAL`, or `BACKDATED` when entered after that day), `clientRequestId`, `createdAt`/`updatedAt` (audit) | DB `CHECK reps > 0`; unique `(userId, clientRequestId)` |

### Rules that protect historical data

- **Several logs per day** are stored as separate `RepLog` rows and summed when read. Nothing is overwritten.
- **Target changes never rewrite the past.** The first log of a day stores a snapshot of that day's target in `DailyExerciseTarget`. Editing a target refreshes only *today's* snapshots, and the change is recorded in `ExerciseTargetHistory`.
- **Backdated workouts.** `POST /api/logs` takes an optional `date`. Any day from the account's creation day to today (both in the user's time zone) is accepted; a future day gives `400 DATE_IN_FUTURE`, an earlier one `400 DATE_BEFORE_ACCOUNT`. There is no 7- or 30-day limit and no need for earlier activity that day. The exercise must have been published (`availableFrom`) and `ACTIVE` at some point that day according to `ExerciseStatusHistory`, so an exercise deactivated or archived later stays loggable for the days it was active (`400 EXERCISE_UNAVAILABLE` otherwise). The day's target is frozen from `ExerciseTargetHistory` as it was on that day. Statistics, streaks, charts and history are all computed from `date`, never from `createdAt`, so a backdated entry lands on its own day and never in today's totals.
- **Users can correct any of their entries.** `PATCH /api/logs/:id` changes `reps`, `note`, `date` and `exerciseId` (re-checked exactly like a new entry); `DELETE /api/logs/:id` removes one. Ownership is part of every query: another user's id gives `404`. A day's target snapshot is removed once its last entry is moved or deleted. `GET /api/logs` lists individual entries (newest workout day first) and `GET /api/logs/exercises?date=YYYY-MM-DD` the exercises loggable on a day.
- **Deactivating or archiving** an exercise hides it from dashboards and blocks new logs, but every past log stays in the history and statistics. **Deleting** an exercise that has logs performs a soft delete (archive). Only an exercise that was never used is removed for real. The admin UI tells you which of the two will happen before you confirm.
- Log creation, target snapshots and target changes run inside **database transactions**. A retried request with the same `clientRequestId` cannot create a duplicate log.
- The server decides the day from the user's own time zone (chosen at registration and changeable in settings). A client cannot set `userId` or `entryType`: the schemas are strict, so unknown fields are rejected, and a `date` is only accepted inside the range above.

### Timed (duration) exercises

- **Goal type.** In the exercise form the admin picks *Repetitions* or *Duration*. A duration is entered as hours, minutes and seconds (minutes and seconds 0–59, total 1 second to 24 hours) and stored as whole seconds (`targetSeconds`). Exercises that existed before the feature are `REPS` through the column default. Changing the goal or its type is recorded in `ExerciseTargetHistory` with its type, and every session keeps the goal it was started with, so old days are never reinterpreted.
- **The timer** (dashboard → *Start*): **Ready** (nothing starts until *Start* is pressed; it shows the daily goal, the time already done today and what remains) → **Countdown** of what remains of the day's goal, with a progress ring → at the goal *"Congratulations! Goal Achieved!"* / *"أحسنت! لقد حققت هدفك!"* → **Overtime**, counting up with no limit. *Finish* shows a summary: target, this session, time done earlier today, counted, extra, remaining and the result. Finishing early is allowed. Only one timer runs at a time.
- **Extra sessions.** When the day's goal is already met, *Start* says *"Great work! You've already completed today's goal. This session will count as extra time."* / *"أحسنت! لقد أكملت هدفك اليومي. هذه الجلسة ستكون إضافية، وسيتم احتساب وقتها كإنجاز إضافي."*; the timer does not count down again, it counts the session up and shows *Extra Session*. The session is saved, kept in the history and counted as extra time. It never changes the goal.
- **Accuracy.** The time is always `now − startedAt` (timestamps, never a tick counter), so a slow or paused tab cannot lose or add time. On *Finish* the duration and end time are frozen before saving, and a double click saves once: the session id (UUID) is made when the timer starts, and the server answers `201` the first time and `200` with the same row after that.
- **Reload, closing the app, locking the phone.** The running timer is kept in `localStorage` (`wt-timer-<userId>`, per account) and resumes from `startedAt` after a reload or when the app is reopened, with a banner on the dashboard. The app **does not run in the background** and says so: while the screen is on it asks for a screen wake lock where supported. If the app was not seen for over 15 minutes, the device clock moved back, or more than 24 hours passed, the timer is marked *interrupted* and the user chooses what to count ("until now" or "until last seen"), or discards it. Sessions under one second are not saved.
- **Several sessions a day add up.** The day's progress on a timed exercise is the sum of its sessions (45 s + 20 s against 60 s is done, with 5 s extra), not the best single session. See *Daily goals* below.
- **Sessions are separate from reps.** `POST /api/sessions` (strict schema, the owner comes from the session cookie), `GET /api/sessions`, `DELETE /api/sessions/:id`. Seconds are never added to reps: the dashboard shows *Time today* separately, and the profile has its own *Timed workouts* block (total time, sessions, average, goals achieved, best session, time beyond goals, a minutes-per-day chart and a per-exercise table) and a *Timed sessions* history. "Reset All Statistics" removes sessions too.

### Custom exercise icons (admin)

- In the icon picker, **"+ Add new icon"** opens a form: Arabic name, English name, an image file and a live preview. The new icon is selected straight away and can be used in any exercise. Users see it wherever the exercise appears.
- **Accepted:** SVG, PNG and WebP, at most 128 KB, width and height 16–1024 px, at most 60 icons. The type is decided by the file's **content** (magic bytes), never by its name or the browser's MIME type; a damaged file is refused. Identical images are stored once.
- **SVG is rebuilt, not trusted:** only an allow-list of drawing elements and attributes is kept; scripts, event handlers, `<foreignObject>`, styles with URLs and any link other than an internal `#id` are dropped, and a `DOCTYPE`, entity, CDATA or processing instruction refuses the file (`ICON_UNSAFE`).
- **Served** from `GET /api/icons/:id/image` (signed-in users only) with `X-Content-Type-Options: nosniff`, a `default-src 'none'; sandbox` CSP and a long immutable cache. The API never returns file paths; images are shown with `<img>` only, and a broken image falls back to the built-in icon.
- **Only ADMIN** can add (`POST /api/admin/icons`) or delete (`DELETE /api/admin/icons/:id?replaceWith=…`). An icon used by exercises (archived and deleted ones included) cannot be deleted until a replacement icon is chosen; the exercises are switched to it in the same transaction and are **never deleted**.
- The service worker still never caches `/api/*`, icon images included. A custom icon that has been seen once is kept by the browser's HTTP cache, and offline before that the built-in fallback is shown.

## Accounts and statistics

### Usernames

A username can be written in any language and in any style: Arabic, English or both, with spaces, digits (Western or Arabic-Indic), symbols, punctuation and emoji. `علي نائل`, `محمد_العراقي`, `Ali Nael`, `Ali_2005`, `علي@البصرة`, `CyberFix!`, `علي123_Ali`, `☆Ali☆` and `مستخدم جديد 2026` are all valid. A single character is fine.

Only the following are refused (`usernameProblem` in `server/src/lib/username.ts`, mirrored by `checkUsername` in the client):

- an empty name, or one made only of spaces;
- more than **64 visible characters** (emoji count as one), or more than 256 UTF-16 code units in storage;
- hidden or control characters: line breaks, tabs, direction overrides (`U+202E`…), zero-width spaces, BOMs, private-use or unassigned code points, letters that render as blank space (`U+3164`…), and piles of five or more combining marks. The zero-width joiner and non-joiner stay allowed because emoji sequences and some scripts need them;
- a name shaped like an email address (`x@y.z`), because sign-in accepts a username *or* an email and such a name could shadow another account's email. `علي@البصرة` is fine.

**What is stored.** `User.id` (a cuid) is the account's identity; the username is a display name and sign-in identifier only. `username` keeps the name exactly as typed (only leading and trailing spaces are removed). `usernameKey` is a separate, unique comparison key that is never shown:

| Ignored when comparing | Example of names treated as the same |
|---|---|
| upper/lower case | `Ali Nael` = `ali nael` |
| extra spaces between words | `Ali Nael` = `Ali   Nael` |
| compatibility forms (NFKC): full-width letters, ligatures, non-breaking spaces | `Ali` = `Ａｌｉ` |
| Arabic tatweel and short-vowel marks | `علي` = `علـي` = `عَلِي` |

Real letter differences are kept: `علي` ≠ `على`, `أحمد` ≠ `احمد`, `Ali_2005` ≠ `Ali 2005`. Registration and a username change return `409 USERNAME_TAKEN` when the key is in use. A user can change only the spelling of their own name (`ali` → `Ali`). Sign-in compares the same key, so any of those spellings reaches the account. Admin search matches the key with a plain substring test, so `_` and `%` are literal.

**Display.** Names are always rendered as text by React, never as HTML, so `<script>` in a name shows up literally. Inputs and labels use `dir="auto"`, so Arabic names read right-to-left and English or mixed names left-to-right. Names inside sentences, such as the greeting and toasts, are wrapped in Unicode isolates so punctuation stays in place. Long names are truncated with the full name in a tooltip, or wrapped in dialogs. All queries go through Prisma, and the admin search uses a parameterized `$queryRaw`.

The migration `20261204120000_unicode_usernames` adds `usernameKey` and fills it from the existing usernames, which were already lowercase ASCII, so every account keeps its name and sign-in. It also drops the old "username must be lowercase" `CHECK`.

### Password policy

The password is the user's choice. The rules are the same for USER and ADMIN accounts:

- **Accepted:** anything that is not empty, from **1 to 128 characters**. `1`, `a`, `12`, `1234`, Arabic or English letters, digits, symbols and spaces are all fine. Nothing requires upper or lower case, digits, symbols or a minimum strength. The password is never trimmed.
- **Rejected:** an empty password, or one over 128 characters. The upper limit is a technical guard against oversized requests.
- **No forced changes:** after signing in, a user goes straight to their account. No first-login change, no "weak password" prompt, no redirect. This also applies after an admin reset or a seed password. Changing a password is always optional, from the profile page.

The rule is shared by registration, password change and admin reset (`passwordSchema` on the server, `checkPassword` in the client). Sign-in accepts any password up to the same limit, so existing passwords keep working.

Simple rules do not change how passwords are stored. Each one is a salted argon2id hash, never plain text, and passwords are never written to logs. The migration `20261204180000_remove_must_change_password` drops the old `mustChangePassword` column. Every account keeps its username, email, role, data and password hash.

### Deleting user accounts (admin)

**Users** (`/admin/users`) has a **Delete account** button on every USER row. The confirmation dialog shows the account's username and email. After confirmation, `DELETE /api/admin/users/:id` runs one transaction that:

- deletes all of that user's `RepLog` and `DailyExerciseTarget` rows, then the `User` row (no orphan records);
- leaves shared data alone: exercises, their target history, and every other user's records;
- makes the account's open sessions invalid immediately, since each request reloads the user from the database. The username and password no longer sign in;
- tells any device that still holds the account's offline copy `ACCOUNT_DELETED` on its next sync. That device deletes its local copy and sends nothing, so the account cannot be brought back from a phone.

Admin accounts, including the signed-in admin, show **Protected** and are refused by the server with `403 PROTECTED_ACCOUNT`. The user list and the overview counts refresh right after a deletion.

**Reset password** on the same row sets a new password (same policy) for a user who forgot theirs, since there is no email on a LAN. All of their sessions end, and they sign in with the new password directly. They can keep it or change it later.

### Resetting statistics (user)

**Progress** (`/profile`) has a **Reset All Statistics** button. The dialog explains that every workout record will be deleted permanently and cannot be undone, and the confirm button stays disabled until the user ticks "I understand".

`POST /api/stats/reset` with `{"confirm":"RESET_ALL_STATISTICS"}` deletes the signed-in user's `RepLog` rows (today's and backdated ones alike) and `DailyExerciseTarget` rows in one transaction. The user is taken from the session only: the strict schema rejects a `userId` in the body, and query parameters are ignored. Every statistic, chart, streak and today's counters are computed from those rows, so they all return to zero. The account, username, email, password, creation date, time zone, language, role and the published exercises are kept, and logging works normally straight away. Repeating the request is harmless. A reset also increments the account's statistics generation. Entries logged offline on another device before the reset are therefore not applied when that device syncs. They are shown there as a conflict for the user to decide (see [offline-sync.md §8](offline-sync.md#8-reset-statistics-and-deleted-accounts)).

## Daily goals: required, counted, extra and remaining

Every (day, exercise) pair is computed on its own, by the same function on the server and the device (`server/src/lib/progress.ts`, an identical copy in `client/src/lib/progress.ts`; a test fails if they differ). Nothing derived is stored: the numbers always come from the entries.

| Value | Definition |
|-------|------------|
| Required | The exercise's goal that applied on that day (reps from the day's snapshot; time from the session's own `targetSeconds`, or today's goal) |
| Actual | Everything recorded that day, for that exercise |
| Counted | `min(Actual, Required)` |
| Extra | `max(Actual − Required, 0)` |
| Remaining | `max(Required − Actual, 0)` |
| Completed | `Actual ≥ Required` |
| State | *Not Started* (nothing yet), *In Progress*, *Completed* (exactly the goal), *Extra Progress* (beyond it) |

- **Totals add per-exercise values only.** Extra time in one exercise never fills the remaining time of another: Plank 180 s of 30 s and Jump Rope 0 of 30 s give required 01:00, counted 00:30, extra 02:30, remaining 00:30.
- **Repetitions and time are never added together.** The dashboard has two cards, *Daily rep goals* and *Daily time goals*, each with required / counted / extra / remaining and *N of M exercises done*, and a collapsed per-exercise list. Time is shown as `mm:ss` (`h:mm:ss` from an hour).
- **Which entry is extra.** Entries are taken in the order they were made (reps by `createdAt`, sessions by `startedAt`). The entry that crosses the goal is split (part counted, part extra); every entry after it is an *extra entry*. Deleting an earlier entry recomputes the split: Plank 60 s with sessions 60 + 90 is counted 60, extra 90; delete the first and it is counted 60, extra 30, still complete.
- **Logging after the goal.** The log dialog shows the daily goal, what is done and what remains, and once the goal is met: *"You've already completed today's goal for this workout! Any reps you record now will count as extra."* / *"لقد أكملت هدفك اليومي لهذا التمرين! جميع العدات التي ستسجلها الآن ستكون عدات إضافية."* The entry is saved as usual.
- **History.** Extra entries and sessions are marked *Extra* / *Extra Session* on the dashboard, in the profile's entries, sessions and daily history, and are never hidden or deleted. The profile's timed block shows total, counted and extra time, goals achieved (days on which an exercise's goal was met), sessions, extra sessions, average and best session.
- **Backdated entries and later goal changes.** An entry belongs to its workout date in the user's time zone, and is measured against the goal of that date. Changing a goal later does not rewrite past days.

## Statistics definitions

All statistics are computed on the server from `RepLog` rows (`server/src/services/stats.ts`). Once a device holds a complete offline copy, it computes the same statistics locally with the same definitions (`client/src/offline/queries.ts`), including entries that haven't synced yet. The app says when that copy is incomplete.

| Statistic | Definition |
|-----------|------------|
| Total reps | Sum of all of the user's logged reps |
| Active days | Number of distinct days that have at least one log |
| **Daily average** | Total reps ÷ calendar days from the first logged day to today, inclusive. Rest days lower it. Active days are shown separately next to it |
| Active-day average | Total reps ÷ active days |
| **Exercise average** | That exercise's total ÷ the number of days on which it was logged |
| Daily goal met | A (day, exercise) pair whose summed reps are ≥ the target that applied on that day (from the snapshot) |
| Current / best streak | Consecutive days with at least one log. The current streak stays alive until today ends |
| Range stats & charts | The same definitions restricted to the selected range (7 days, 30 days, 90 days, 1 year, all). The timeline is zero-filled so rest days show up as gaps |

Future days are never counted. Days before an exercise became available cannot contain logs, because logging is refused before `availableFrom`.

## Security notes

- **Passwords:** argon2id hashes, and the same generic error for an unknown user or a wrong password. Login and registration have strict rate limits; every other API call, password changes included, has a general limit.
- **Sessions:** a signed JWT in an `httpOnly`, `SameSite=Strict` cookie (`Secure` behind HTTPS: `start.bat` sets `COOKIE_SECURE=true` for the app in HTTPS mode). The token carries a `tokenVersion`, so a password change revokes all other sessions.
- **RBAC:** enforced on every admin route on the server, not just hidden in the UI. Admins and users have separate login portals.
- **Ownership / IDOR:** every log query is scoped to the signed-in user's id. Another user's log returns `404`. Sync operations never carry a user id: the owner always comes from the session.
- **Offline data:** the service worker never caches `/api` responses. Personal data on a device lives in IndexedDB, one database per account, and is removed on sign-out once everything has synced. No password or token is stored on the device. That data is not encrypted on the device, so protect the device with a screen lock.
- **Mass assignment:** every request body is parsed by a strict zod schema, and only allow-listed fields reach the database.
- **CSRF:** `SameSite=Strict` cookies plus an `Origin`/`Referer` same-origin check on state-changing requests.
- **Headers:** helmet with a strict Content-Security-Policy (no inline scripts). JSON bodies are limited to 20 kB.
- **Errors:** clients receive stable error codes and safe messages. Stack traces are logged on the server only.
- **Validation:** on both sides. The client validates for fast feedback and the server validates authoritatively. Reps must be whole numbers from 1 to 10,000; zero, negative, fractional and non-numeric values are rejected, and the database enforces `reps > 0` as well.

### Known dependency advisories

At the time of writing, `npm audit` reports advisories in:

- `zod` 3: memory exhaustion when parsing very large collections. The impact here is low, since request bodies are capped at 20 kB and the only array (the sync push) is limited to 50 operations. The fix requires the breaking upgrade to zod 4.
- Prisma 6 transitive dependencies (CLI/tooling). The fix requires Prisma 7.

Both upgrades are recommended as a follow-up, but they are major-version migrations, so they were not applied automatically.

## Switching to PostgreSQL

1. In `server/prisma/schema.prisma`, set `provider = "postgresql"`.
2. Set `DATABASE_URL="postgresql://user:pass@host:5432/workouts"`.
3. Delete `server/prisma/migrations/` and run `npm run db:migrate:dev -w server -- --name init` to generate PostgreSQL migrations. Copy the hand-written `CHECK` constraints (positive `reps`/targets, roles, statuses, lowercase emails, username lengths) from the SQLite migration into the generated SQL.
4. Run `npm run db:seed`.

