# Overview

[العربية](../ar/overview.md) · [Documentation index](../README.md)

Daily Workout Tracker is a small self-hosted app for logging exercise every day. You run it on one computer at home, and everyone in the house uses it from their phone or laptop over the home Wi-Fi. Nothing is hosted on the internet.

## What it does

- **Admins** publish the exercises and set a daily target for each one: a number of reps (20 push-ups) or a time (a 1-minute plank, done with the built-in timer). They can upload their own exercise icons and manage user accounts.
- **Users** log their reps through the day, see what's left of today's goal, and follow their history: streaks, a consistency calendar, daily charts and per-exercise totals. Past days can be filled in later.
- **Works offline.** Once installed on a phone, the app opens without a connection. Workouts logged away from home stay on the phone and are sent to the server the next time the phone is back on the home network. Nothing is duplicated, and if the same entry was changed in two places you choose which version to keep.
- English and Arabic (right-to-left), light and dark themes, phone and desktop layouts.

## How it runs

```
 Phones, laptops (same Wi-Fi)                   The server computer (Windows)
 ────────────────────────────                   ─────────────────────────────────────────
 https://192.168.1.50  ──── HTTPS, port 443 ──▶ Caddy (HTTPS proxy)
                                                    │
                                                    ▼  127.0.0.1:3000, this computer only
                                                Node.js app (website + API)
                                                    │
                                                    ▼
                                                SQLite file (server/prisma/*.db)
```

- **One computer is the server.** It runs a Node.js app, with Caddy in front of it for HTTPS. The database is a single SQLite file. There is no Docker, no database server and no Redis.
- **The other devices only need a browser.** Each one trusts your home certificate authority once, after which `https://<server IP>` opens without warnings and the app can be installed.
- **It stays on your network.** The app refuses connections from public internet addresses, the firewall rule only admits the local subnet, and no router port is opened. See [Home network](home-network.md).

`start.bat` does nearly all of the setup itself: it creates the config file, the certificates and the database, and it starts everything. `stop.bat` stops it without touching your data.

## Who it is for

Families, flatmates or a small team who want a shared workout log without an account at some online service. You need a Windows computer that can stay on while people use the app (a desktop or an always-on laptop). Linux and macOS scripts are included but have had far less testing than Windows.

## Where to go next

1. [Installation](installation.md): from download to the first sign-in.
2. [Home network](home-network.md): a stable IP, the firewall, and why `localhost` only works on the server.
3. [HTTPS and certificates](https.md): trusting the certificate on phones and other computers.
4. [Installing the app and offline use](pwa-offline.md).
5. [Backup and restore](backup-restore.md).
6. [Troubleshooting](troubleshooting.md) and the [FAQ](faq.md).
7. [Development and contributing](development.md).
