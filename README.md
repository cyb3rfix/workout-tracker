<p align="center">
  <img src="client/public/favicon.svg" width="88" height="88" alt="Workout Tracker logo">
</p>

<h1 align="center">Daily Workout Tracker</h1>

<p align="center">
  <strong>Every rep counts.</strong><br>
  A self-hosted workout log for the whole household: installable, offline-first, over real HTTPS on your home Wi-Fi.
</p>

<p align="center">
  <img alt="Node.js 20.19+ or 22.12+" src="https://img.shields.io/badge/Node.js-20.19%2B%20%7C%2022.12%2B-4B3F9E?logo=nodedotjs&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-4B3F9E?logo=typescript&logoColor=white">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-4B3F9E?logo=react&logoColor=white">
  <img alt="SQLite" src="https://img.shields.io/badge/SQLite-4B3F9E?logo=sqlite&logoColor=white">
  <img alt="PWA, offline-first" src="https://img.shields.io/badge/PWA-offline--first-4B3F9E?logo=pwa&logoColor=white">
</p>

<p align="center">
  <a href="README.ar.md">العربية</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="#quick-start">Quick start</a>
</p>

| Today | Progress | Themes |
|---|---|---|
| ![Today screen](design/02-today.png) | ![Progress screen](design/03-progress.png) | ![Light and dark themes](design/04-themes.png) |

## About

Daily Workout Tracker runs on one Windows computer at home. Everyone in the house uses it from their phone or laptop over the home Wi-Fi. An admin publishes the exercises and their daily targets, and each person logs their reps through the day and follows their progress. Nothing is hosted on the internet, and no account at an online service is needed.

## Features

- **Daily targets.** An admin publishes exercises, each with a daily target in reps (20 push-ups) or time (a 1-minute plank, with a built-in timer). Custom exercise icons can be uploaded.
- **Progress.** Streaks, a consistency calendar, daily charts and per-exercise totals. Past days can be filled in later.
- **Works offline.** Installed on a phone, the app opens without a network. Workouts logged away from home sync when you're back, with no duplicates and a clear choice when the same entry was changed in two places.
- **Arabic and English**, right-to-left included, light and dark themes, phone and desktop layouts.
- **Stays private.** Local HTTPS with your own certificate authority, LAN-only access, no analytics or cloud services. Passwords are hashed with argon2id.
- **Simple to run.** `start.bat` sets up everything (settings, certificates, database) and `stop.bat` stops only this app. Data is one SQLite file, backed up with `backup.bat`.

## Tech stack

| Layer | Technologies |
|---|---|
| Server | Node.js · Express 4 · TypeScript · Prisma 6 · SQLite · argon2id · JWT in an httpOnly cookie · zod · helmet |
| Client | React 19 · Vite 8 · TypeScript · Tailwind CSS 4 · React Router 7 · TanStack Query 5 · Recharts |
| Offline | Generated service worker · IndexedDB store · operation queue and sync engine |
| HTTPS on the LAN | mkcert (your own certificate authority) · Caddy (reverse proxy) |
| Tests | Vitest + Supertest (API) · Playwright (browser end-to-end) |

## How it works

```
 Phones, laptops (same Wi-Fi)                   The server computer (Windows)
 ────────────────────────────                   ─────────────────────────────────────────
 https://192.168.1.50  ──── HTTPS, port 443 ──▶ Caddy (HTTPS proxy)
                                                    │
                                                    ▼  127.0.0.1:3000, this computer only
                                                Node.js app (website + API)
                                                    │
                                                    ▼
                                                SQLite file
```

| Folder | Contents |
|---|---|
| `server/` | Express API (also serves the built app in production), Prisma schema and migrations, API tests |
| `client/` | React app, offline store and sync engine (`src/offline`), service worker (`pwa/`) |
| `scripts/` | `lan.mjs`: the start / stop / status / backup launcher behind the `.bat` files |
| `caddy/` | HTTPS proxy configuration |
| `e2e/` | Playwright browser tests |
| `docs/` | User guides in English and Arabic, plus developer reference |

## Requirements

- Windows 10 or 11 for the server (Linux and macOS scripts exist but are less tested)
- [Node.js](https://nodejs.org) 22 LTS (22.12+; 20.19+ also works)
- [mkcert](https://github.com/FiloSottile/mkcert) and [Caddy](https://caddyserver.com)
- Phones and other devices on the same home network

## Quick start

```bat
winget install --id FiloSottile.mkcert -e
winget install --id CaddyServer.Caddy -e
```

1. Download or clone this repository into a permanent folder (not inside OneDrive or Dropbox).
2. Optional: copy `server\.env.example` to `server\.env` and set your own `SEED_ADMIN_PASSWORD`.
3. Double-click **`start.bat`**. The first run takes a few minutes and prints the addresses to open.
4. Set the home network to **Private** in Windows settings, then run **`firewall-allow.bat`** as administrator.
5. Sign in as admin (see [Accounts](#accounts)) and change the password right away.
6. On each phone, install `certs\phone\workout-rootCA.crt` as a CA certificate, open `https://<server IP>`, and install the app.

The full walkthrough is in the [installation guide](docs/en/installation.md).

> **Prefer to let an AI do it?** If you use an AI coding assistant that can run commands on your computer (such as Claude Code), the installation guide ends with a [ready-made prompt](docs/en/installation.md#14-letting-an-ai-assistant-do-the-setup). Paste it in and the assistant downloads, installs and sets up the whole project for you, then lists the few steps you still do yourself (the firewall rule and trusting the certificate on each phone). Read each step before you approve it.

## Accounts

| Role | How the account is created | Where to sign in |
|---|---|---|
| **Admin** | Once, by the first start. Username `admin`; the password is `SEED_ADMIN_PASSWORD` from `server\.env`, or the public default `admin` if you didn't set one. | `https://<server>/admin/login` |
| **User** | Each person registers. Registration always creates a normal user, never an admin. | `https://<server>/login` |

The default admin password is published in this repository, so **change it at the first sign-in** (Settings). No screen or API can turn a user into an admin. Admins manage exercises, icons and user accounts; users log workouts and see their own progress.

## Offline use and sync

After one online sign-in, an installed copy of the app keeps working without a connection. Changes are queued on the device and sent in order when the server is reachable again. Each change has a unique ID, so a retried send is applied once. If the same entry was changed in two places, the app shows both versions and lets you choose. Details: [Installing the app and offline use](docs/en/pwa-offline.md).

## HTTPS on the home network

Phones only install the app and keep it offline over HTTPS. `start.bat` uses mkcert to create a certificate authority that belongs to **your** installation, issues the server certificate from it, and runs Caddy in front of the app. Each device trusts the public `workout-rootCA.crt` once; the CA's private key never leaves the server. Details: [HTTPS and certificates](docs/en/https.md) and [Home network](docs/en/home-network.md).

## Testing

```bash
npm test                      # API tests on an isolated test database
npm run typecheck -w server   # server type check (the client is type-checked by its build)
npm run build                 # server and client production builds
```

The API suite never touches the database configured in `server/.env`. Browser tests (`npm run test:e2e`, `test:e2e:offline`, `test:e2e:goals`, `test:e2e:timed`, …) need Playwright's Chromium and a separate, disposable server and database: see [docs/reference/testing.md](docs/reference/testing.md).

## Documentation

| | |
|---|---|
| [Overview](docs/en/overview.md) | What it does and how it works |
| [Installation](docs/en/installation.md) | Step by step, settings, updates, and a prompt for AI-assisted setup |
| [Home network](docs/en/home-network.md) | IP address, DHCP reservation, firewall, `localhost` vs LAN IP |
| [HTTPS and certificates](docs/en/https.md) | mkcert, Caddy, trusting the CA on Android, iPhone and PCs |
| [Installing the app and offline use](docs/en/pwa-offline.md) | PWA install, sync, conflicts |
| [Backup and restore](docs/en/backup-restore.md) | Backups, restoring, moving to another computer |
| [Troubleshooting](docs/en/troubleshooting.md) · [FAQ](docs/en/faq.md) | When something doesn't work |
| [Development and contributing](docs/en/development.md) | Dev setup, tests, project layout |

All guides: [docs/README.md](docs/README.md).

## Security notes

- The app is meant for a **private home network only**. Don't forward router ports to it or expose it through tunnels or a VPS.
- Each installation creates its **own** certificate authority. Only the public `workout-rootCA.crt` goes on devices; `rootCA-key.pem` never leaves the server.
- `server\.env`, databases, certificates, keys, logs and backups are in `.gitignore`. Keep them out of any repository.
- To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Contributing

Issues and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md) and the [development guide](docs/en/development.md).

## Credits

Created and developed by **Cyb3rFix** · GitHub: [github.com/cyb3rfix](https://github.com/cyb3rfix)

Copyright © 2026 Cyb3rFix

## License

No license has been chosen yet, so normal copyright applies. Ask the owner before reusing the code beyond your own use.
