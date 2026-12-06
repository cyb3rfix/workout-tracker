# Contributing

[العربية](docs/ar/development.md#المساهمة)

Thanks for taking an interest in Daily Workout Tracker. The full developer guide (setup, commands, project layout and database changes) is in [docs/en/development.md](docs/en/development.md). This page is the short version.

## Before you start

- Open an issue first for anything bigger than a small fix, so the approach can be agreed on.
- Keep changes focused. Don't mix refactoring with behaviour changes.

## Set up

```bash
cp server/.env.example server/.env   # then set JWT_SECRET to a long random value
npm run setup                        # npm install, migrations, first admin
npm run dev                          # API on http://localhost:4000, app on http://localhost:5173
```

Use a separate development database. Never point tests or seeds at a database with real data.

## Before opening a pull request

```bash
npm test
npm run typecheck -w server
npm run build
```

- Say which browser tests you ran (`npm run test:e2e*`). They need a disposable server and database: see [docs/reference/testing.md](docs/reference/testing.md).
- UI changes must work in English and Arabic (right-to-left), in light and dark themes, and at phone and desktop widths. Follow [docs/reference/design-system.md](docs/reference/design-system.md).
- Changes to the service worker, IndexedDB or the sync engine need extra care: read [docs/reference/offline-sync.md](docs/reference/offline-sync.md) and run the offline browser test.
- Migrations must never silently drop user data; real installations apply them with `prisma migrate deploy`.
- The user guides exist in English and Arabic. If you change one, update the other or say in the pull request that the translation is pending.
- Never commit `.env` files, databases, certificates, keys, logs or screenshots with real data.

## Security issues

Don't report vulnerabilities in a public issue. See [SECURITY.md](SECURITY.md).
