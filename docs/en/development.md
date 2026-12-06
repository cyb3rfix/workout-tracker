# Development and contributing

[العربية](../ar/development.md) · [Documentation index](../README.md)

- [Stack](#stack)
- [Project layout](#project-layout)
- [Running in development](#running-in-development)
- [Useful scripts](#useful-scripts)
- [Tests](#tests)
- [Production build without the launcher](#production-build-without-the-launcher)
- [Database changes](#database-changes)
- [Contributing](#contributing)
- [Reference documents](#reference-documents)

## Stack

| Layer | Stack |
|---|---|
| Server | Node.js · Express 4 · TypeScript · Prisma 6 · SQLite · argon2id · JWT in an httpOnly cookie · zod · helmet · express-rate-limit |
| Client | React 19 · Vite 8 · TypeScript · Tailwind CSS 4 · React Router 7 · TanStack Query 5 · Recharts |
| Offline | Generated service worker (`client/pwa/`), IndexedDB store, operation queue and sync engine (`client/src/offline/`) |
| Tests | Vitest + Supertest (API) · Playwright (browser end-to-end) |
| LAN launcher | `scripts/lan.mjs` (Node built-ins only) · mkcert · Caddy |

## Project layout

```
.
├── server/                Express API; in production it also serves the built client
│   ├── prisma/            schema.prisma, migrations/, seed.ts
│   ├── src/
│   │   ├── routes/        auth, user (dashboard/logs/stats), profile, admin, icons, sync
│   │   ├── services/      logging rules, statistics, sessions, offline sync
│   │   ├── middleware/    authentication, roles, same-origin guard, rate limits, errors
│   │   └── lib/           passwords, tokens, dates and time zones, validation
│   └── tests/             API test suite
├── client/
│   ├── src/
│   │   ├── pages/         login, register, dashboard, profile, settings, admin/*
│   │   ├── components/    UI kit, charts, dialogs, app shell, sync status
│   │   ├── offline/       IndexedDB store, queue, sync engine, local statistics
│   │   └── i18n/          English and Arabic messages, RTL
│   ├── pwa/               service worker template and its Vite plugin
│   └── public/            icons, manifest, offline page
├── scripts/lan.mjs        start / stop / status / backup launcher
├── caddy/Caddyfile        HTTPS proxy configuration
├── e2e/                   Playwright browser tests
├── docs/                  this documentation
├── design/                brand board and screenshots
└── *.bat, *.sh            launchers for Windows and Linux/macOS
```

## Running in development

Requirements: Node.js 22.12+ (or 20.19+) and npm.

```bash
cp server/.env.example server/.env   # then set JWT_SECRET to a long random value
npm run setup                        # npm install, migrations, first admin
npm run dev                          # API on http://localhost:4000, app on http://localhost:5173
```

Generate a secret with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

The Vite dev server proxies `/api` to port 4000. Sign in at `http://localhost:5173/admin/login`.

Use a separate database for development, so you never experiment on real data: set for example `DATABASE_URL="file:./dev.db"` in your development `.env`. Sample exercises (development only):

```bash
npm run db:seed -w server -- --with-exercises
```

## Useful scripts

| Command | What it does |
|---|---|
| `npm run dev` | API and client with hot reload. |
| `npm run build` | Builds `server/dist` and `client/dist`. |
| `npm start` | Runs the built server. |
| `npm test` | API tests on an isolated database (`server/prisma/test.db`). |
| `npm run typecheck -w server` | TypeScript check for the server. The client is checked by its build (`tsc -b`). |
| `npm run db:migrate` | `prisma migrate deploy`: applies pending migrations, never resets. |
| `npm run db:seed` | Creates the first admin if none exists. |
| `npm run test:e2e*` | Browser tests: see [Tests](#tests). |
| `node scripts/lan.mjs start\|stop\|status\|backup\|port` | What the `.bat` / `.sh` launchers call. |

Never run `prisma migrate reset`, `prisma db push --force-reset` or the `--with-exercises` seed against a database that holds real data.

## Tests

```bash
npm test
```

The API suite runs against `server/prisma/test.db`, which it creates and wipes itself; it never touches the database in `server/.env`.

The browser tests (`npm run test:e2e`, `test:e2e:offline`, `test:e2e:icons`, `test:e2e:goals`, `test:e2e:timed`) need Playwright's Chromium (`npx playwright install chromium`) and a separate **throwaway** server and database. The setup for each is in [reference/testing.md](../reference/testing.md). Some of them refuse to run against `dev.db`; in any case, point them only at a database you can lose.

## Production build without the launcher

`start.bat` is the supported way to run the app at home. If you want to run the server yourself, for example behind your own proxy:

```bash
npm run build
NODE_ENV=production npm start
```

The server then also serves `client/dist`, so the app and API share one origin. In `server/.env`:

- `JWT_SECRET`: at least 32 random characters. The server refuses to start in production with a weak value.
- `DATABASE_URL`, then `npm run db:migrate`.
- `COOKIE_SECURE=true` only when the app is served over HTTPS. Over plain HTTP, browsers would drop the session cookie.
- `TRUST_PROXY`: `0` without a proxy, the number of proxies in front, or `loopback` for a proxy on the same computer.
- Keep `LAN_ONLY=true` unless you know exactly why you're changing it.

## Database changes

1. Change `server/prisma/schema.prisma`.
2. Create a migration against your **development** database: `npm run db:migrate:dev -w server -- --name <short-name>`.
3. Check the generated SQL and commit it with the schema change. Migrations must never drop user data silently. Existing rows have to survive, because real installations apply them with `migrate deploy` on their own data.
4. `start.bat` applies it on the next start, after copying the database to `backups/`.

The rules that protect historical data (targets as they were on each day, archived exercises keeping their history, and so on) are in [reference/internals.md](../reference/internals.md).

## Contributing

- Open an issue first for anything bigger than a small fix, so the approach can be agreed on.
- Keep changes focused. Don't mix refactoring with behaviour changes.
- Run `npm test`, `npm run typecheck -w server` and `npm run build` before opening a pull request, and say which browser tests you ran.
- UI changes must work in English and Arabic (RTL), light and dark, on phone and desktop widths. Follow [reference/design-system.md](../reference/design-system.md).
- Changes to the service worker, IndexedDB or sync engine need extra care: read [reference/offline-sync.md](../reference/offline-sync.md) first, and run the offline browser test.
- Never commit `.env` files, databases, certificates, keys, logs or screenshots with real data. `.gitignore` covers the usual names; check `git status` anyway.
- Documentation exists in English and Arabic. If you change one, update the other, or say in the pull request that the translation is pending.

The repository doesn't have a license yet. Until one is added, ask the owner before reusing the code elsewhere.

## Reference documents

| Document | Contents |
|---|---|
| [reference/internals.md](../reference/internals.md) | Routes, data model, rules for history, timed exercises, icons, usernames, passwords, statistics, security notes, PostgreSQL |
| [reference/offline-sync.md](../reference/offline-sync.md) | Offline-first architecture, queue, idempotency, conflicts, sync protocol |
| [reference/testing.md](../reference/testing.md) | What each test suite covers and how to run the browser tests |
| [reference/design-system.md](../reference/design-system.md) | Implemented design tokens and components |
| [reference/design-brief.md](../reference/design-brief.md) | The original "The Wave" design brief that code comments refer to |
