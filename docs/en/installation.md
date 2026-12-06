# Installation

[العربية](../ar/installation.md) · [Documentation index](../README.md)

This guide takes you from nothing to a running server that phones on your Wi-Fi can open. It assumes a **Windows 10 or 11** computer as the server. Plan for about 20 minutes, most of it spent on downloads.

- [1. Requirements](#1-requirements)
- [2. Get the code](#2-get-the-code)
- [3. Install mkcert and Caddy](#3-install-mkcert-and-caddy)
- [4. Optional: set the admin password before the first start](#4-optional-set-the-admin-password-before-the-first-start)
- [5. First start](#5-first-start)
- [6. Let other devices in](#6-let-other-devices-in)
- [7. First sign-in](#7-first-sign-in)
- [8. Phones and other computers](#8-phones-and-other-computers)
- [9. Daily use: start, stop, status](#9-daily-use-start-stop-status)
- [10. Settings in server/.env](#10-settings-in-serverenv)
- [11. The database](#11-the-database)
- [12. Linux and macOS](#12-linux-and-macos)
- [13. Updating to a newer version](#13-updating-to-a-newer-version)
- [14. Letting an AI assistant do the setup](#14-letting-an-ai-assistant-do-the-setup)

## 1. Requirements

| What | Version | Notes |
|---|---|---|
| Windows | 10 or 11 | The server. It must stay on while the app is in use. |
| [Node.js](https://nodejs.org) | **22 LTS** recommended (22.12 or newer); 20.19+ also works | npm comes with it. Node 21, and 20.18 or older, won't work: the build tool needs a newer version. |
| [mkcert](https://github.com/FiloSottile/mkcert) | any recent | Creates your private certificate authority and the HTTPS certificate. |
| [Caddy](https://caddyserver.com) | 2.x | The HTTPS proxy in front of the app. |
| Git | optional | Only if you clone instead of downloading the ZIP. |
| Disk | about 1 GB | Mostly `node_modules`. |
| Internet | first start only | To download dependencies. After that, everything works without internet. |

All devices must be on the **same home network** (the same router). Guest Wi-Fi networks usually keep devices apart, so the app won't be reachable from them.

To check Node.js, open a terminal (PowerShell or Command Prompt) and run:

```bat
node --version
```

## 2. Get the code

Pick a folder you will keep, for example `C:\Apps\Workout Tracker` (spaces in the path are fine). Then either:

- **Git:** `git clone <repository URL> "C:\Apps\Workout Tracker"`
- **ZIP:** on the GitHub page use *Code → Download ZIP* and extract it into that folder. If Windows shows an *Unblock* checkbox under the ZIP's *Properties*, tick it before extracting so the scripts aren't blocked.

Don't put the folder inside OneDrive, Dropbox or another sync folder. The database file changes constantly while the app runs, and sync clients can lock or duplicate it.

## 3. Install mkcert and Caddy

In a terminal:

```bat
winget install --id FiloSottile.mkcert -e
winget install --id CaddyServer.Caddy -e
```

If `winget` isn't available, download both from their official releases ([mkcert](https://github.com/FiloSottile/mkcert/releases), [Caddy](https://github.com/caddyserver/caddy/releases)), put the `.exe` files in a folder of your choice, and set their full paths in `server/.env` as `MKCERT_PATH=` and `CADDY_PATH=` (see [section 10](#10-settings-in-serverenv)).

A terminal that was already open won't see newly installed tools. That doesn't matter here: `start.bat` also looks in winget's install folder.

## 4. Optional: set the admin password before the first start

The first start creates one admin account: username `admin`, password `admin`. That default is public (it's written in this repository), so change it, either now or right after the first sign-in (step 7).

To set it now:

1. Copy `server\.env.example` to `server\.env`.
2. Open `server\.env` in a text editor and change `SEED_ADMIN_PASSWORD=admin` to a password of your own. You can change `SEED_ADMIN_USERNAME` and `SEED_ADMIN_EMAIL` as well.
3. Leave `JWT_SECRET` alone. The first start replaces the placeholder with a random secret.

These lines are read only while no admin exists. Changing them later does nothing; change the password from **Account** in the app instead.

`server\.env` holds your secret key, so never share or commit it. It's already in `.gitignore`.

## 5. First start

Double-click **`start.bat`**. The first run takes a few minutes. The script:

1. checks Node.js and npm;
2. creates `server\.env` if it's missing, with a freshly generated `JWT_SECRET` (an existing file is never overwritten);
3. finds mkcert and Caddy, then creates your **local certificate authority** and a certificate for this computer. Windows asks whether to install a certificate called "mkcert development CA": click **Yes**;
4. checks that ports 3000 and 443 are free. If another program is using one, it says which program and stops. It never closes it;
5. runs `npm install` and builds the app, only when needed;
6. prepares the database: creates it, applies migrations and creates the admin. If the database already exists and has migrations to apply, it saves a copy in `backups\` first;
7. starts the app and Caddy in the background, checks that HTTPS really works, and prints the addresses.

You can close the window afterwards; the app keeps running. A successful start ends like this:

```
Status: RUNNING

Open on this computer:
  https://localhost

Open on phones, tablets and other PCs on the same Wi-Fi/router (HTTPS):
  https://192.168.1.50   (Wi-Fi)
```

Your address will be different. If something fails, the window says what went wrong and what to do about it, and the details are in the `logs\` folder. See [Troubleshooting](troubleshooting.md).

## 6. Let other devices in

Windows Firewall blocks other devices until you allow them. You do this once:

1. Make sure your home network is set to **Private**: *Settings → Network & internet → Wi-Fi (or Ethernet) → your network → Network profile type → Private*.
2. Double-click **`firewall-allow.bat`** and accept the administrator prompt.

That adds a single rule: incoming TCP on port 443, Private networks only, local subnet only. The details are in [Home network](home-network.md#4-the-windows-firewall).

## 7. First sign-in

1. On the server, open **https://localhost/admin/login**.
2. Sign in as `admin` with the password from step 4 (`admin` if you didn't change it).
3. If you kept the default password, change it now: **Account** → change password.
4. Under **Exercises**, add the exercises and their daily targets.

Everyone else registers at `https://<server IP>/register`. Registration always creates a normal user, never an admin.

## 8. Phones and other computers

Each device has to trust your certificate authority once. The file to install is **`certs\phone\workout-rootCA.crt`**. It's a public certificate, safe to copy to your own devices. Step by step:

- [Android](https.md#6-trust-the-ca-on-android)
- [iPhone, iPad, other Windows PCs, Mac and Linux](https.md#7-iphone-ipad-and-other-computers)

Then open the address `start.bat` printed (for example `https://192.168.1.50`) and install the app from the browser menu: see [Installing the app and offline use](pwa-offline.md).

## 9. Daily use: start, stop, status

| Script | What it does |
|---|---|
| `start.bat` | Starts the app and Caddy. If they're already running, it shows the addresses again, and renews the certificate if the IP changed. |
| `stop.bat` | Stops only this app's server and Caddy, gracefully. Data and certificates are kept. Safe to run twice. |
| `status.bat` | Shows whether it's running, the addresses and the certificate's expiry date. |
| `backup.bat` | Saves a copy of the database in `backups\`. Run `stop.bat` first. See [Backup and restore](backup-restore.md). |
| `firewall-allow.bat` / `firewall-remove.bat` | Adds or removes the firewall rule (administrator). |

The app does **not** start with Windows. After a reboot, run `start.bat` again. To start it automatically, press `Win+R`, type `shell:startup`, and put a shortcut to `start.bat` in the folder that opens.

## 10. Settings in server/.env

Most people never need to change anything. The file is created on the first start from `server\.env.example`, which explains every line.

| Setting | Default | Meaning |
|---|---|---|
| `HTTPS_MODE` | `caddy` | `caddy`: HTTPS on port 443 through Caddy. `off`: plain HTTP on `LAN_HOST:LAN_PORT`, with no offline use or installing on phones. |
| `HTTPS_PORT` | `443` | The port phones connect to. If another program already uses 443, set `8443` and open `https://<IP>:8443`. Run `firewall-allow.bat` again after changing it. |
| `LAN_PORT` | `3000` | The app's internal port. In `caddy` mode it listens on `127.0.0.1` only. |
| `LAN_HOST` | `0.0.0.0` | Used only with `HTTPS_MODE=off`. |
| `LAN_ONLY` | `true` | Refuses connections from public IP addresses. Keep it on. |
| `MKCERT_PATH`, `CADDY_PATH` | empty | Full paths to the tools, if they aren't found automatically. |
| `DATABASE_URL` | `file:./workouts.db` | The SQLite file, relative to `server\prisma\`. |
| `JWT_SECRET` | generated | Signs sign-in sessions. Changing it signs everyone out. Keep it private. |
| `SESSION_TTL_HOURS` | `12` | How long a sign-in lasts. |
| `SEED_ADMIN_*` | `admin` / `admin@example.com` / `admin` | The first admin, used only while no admin exists. |
| `PORT`, `CLIENT_ORIGIN`, `NODE_ENV`, `COOKIE_SECURE`, `TRUST_PROXY` | | For development, or for running behind your own proxy. `start.bat` sets the last two itself. See [Development](development.md). |

After changing `server\.env`, run `stop.bat` and then `start.bat`.

## 11. The database

There's nothing to do by hand: `start.bat` creates the database on the first run and keeps it up to date. Every start runs two safe steps:

- `prisma migrate deploy` applies any new migrations that came with an update. It never resets or deletes data. When the database exists and migrations are pending, a copy goes to `backups\` first.
- The seed creates the first admin, only if there's no admin yet. It never changes existing accounts.

All users, exercises and logs live in one file: `server\prisma\workouts.db`, or whatever `DATABASE_URL` names. Back it up regularly: see [Backup and restore](backup-restore.md).

## 12. Linux and macOS

`start.sh` and `stop.sh` run the same launcher (`node scripts/lan.mjs start|stop|status|backup`). Install Node.js 22 LTS, `mkcert` and `caddy` with your package manager, then run `./start.sh`. The firewall scripts are Windows-only, so allow TCP 443 from your local subnet in your own firewall (for example `sudo ufw allow from 192.168.1.0/24 to any port 443 proto tcp`). Binding port 443 on Linux may need extra permission; `HTTPS_PORT=8443` avoids that. These scripts have had much less testing than the Windows ones.

## 13. Updating to a newer version

1. Run `stop.bat`, then `backup.bat`. An extra copy never hurts.
2. Get the new code: `git pull`, or download the new ZIP and copy it over the old folder. Keep your `server\.env`, `server\prisma\*.db`, `certs\` and `backups\`.
3. Run `start.bat`. It installs, rebuilds and migrates as needed, and copies the database first if a migration is pending.

Apps installed on phones pick up the new version on their own and offer **Update now**.

## 14. Letting an AI assistant do the setup

If you use an AI coding assistant that can run commands on your computer (Claude Code or similar), you can hand it the prompt below. Replace the two placeholders first, and read each step before you approve it, especially anything that needs administrator rights.

```text
Set up the "Daily Workout Tracker" app on this Windows computer so devices on my home network can use it.

Repository: <REPOSITORY_URL>
Install folder: <INSTALL_FOLDER>

Follow docs/en/installation.md and docs/en/https.md from the repository, in order:
1. Check Node.js (22.12+ or 20.19+), npm, mkcert and Caddy. Tell me what is missing and ask before installing anything.
2. Clone or update the repository in the install folder.
3. Run start.bat and report the result and the addresses it prints.
4. List the steps I must do myself: firewall-allow.bat (administrator), the Private network profile, a DHCP reservation in the router, and installing certs\phone\workout-rootCA.crt on each phone.

Rules:
- Never delete, reset or recreate the database. Never run "prisma migrate reset", "prisma db push --force-reset", or the seed with sample data against a real database.
- Before changing server\.env or any other configuration file, save a backup copy of it.
- Never print or paste the contents of server\.env, JWT_SECRET, passwords, private keys or certificates. File names and paths are fine.
- rootCA-key.pem never leaves this computer. Only certs\phone\workout-rootCA.crt goes to phones.
- Keep everything on the local network: no router port forwarding, no tunnels (Cloudflare Tunnel, ngrok or similar), no VPS, no cloud hosting.
- Stop only this app's processes, with stop.bat. Never kill processes by name (for example taskkill /IM node.exe).
- Don't commit, push or deploy anything.
- Only report a test as passed if you actually ran it. You can't test a phone from this computer, so list the phone checks as "for me to do".
- If a step fails, stop, show the error, and ask me before trying anything risky.
```
