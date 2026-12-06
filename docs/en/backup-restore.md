# Backup and restore

[العربية](../ar/backup-restore.md) · [Documentation index](../README.md)

Everything the app knows (accounts, exercises, every logged set and timed session, uploaded icons) lives in **one SQLite file** on the server. Backing up means copying that file while the server is stopped.

- [1. What to back up](#1-what-to-back-up)
- [2. Make a backup](#2-make-a-backup)
- [3. Automatic copies before migrations](#3-automatic-copies-before-migrations)
- [4. Keep a copy somewhere else](#4-keep-a-copy-somewhere-else)
- [5. Restore a backup](#5-restore-a-backup)
- [6. Moving to another computer](#6-moving-to-another-computer)

## 1. What to back up

| What | Where | Why |
|---|---|---|
| **The database** | `server\prisma\workouts.db` (the file named by `DATABASE_URL`) | All the data. This is the one that matters. |
| `server\.env` | `server\` | Your settings and `JWT_SECRET`. Without it, a new secret is generated and everyone signs in again; no data is lost. **Contains secrets**: keep its copy private. |
| Certificates | `certs\` and the mkcert folder | Not needed. If they're lost, `start.bat` creates new ones, and you install the new CA on your devices again. Don't copy `rootCA-key.pem` around just to "back it up". |

Offline changes that a phone hasn't synced yet are only on that phone. They reach the database, and so your backups, once the phone shows **Synced**.

## 2. Make a backup

1. Run **`stop.bat`**. A copy taken while the server is writing could be incomplete, so the backup script refuses to run while the server is up.
2. Run **`backup.bat`**. (Linux/macOS, or any terminal: `node scripts/lan.mjs backup`.)
3. Run **`start.bat`** again.

The copy goes to the `backups\` folder in the project, named after the database and the time, for example:

```
backups\workouts-2026-01-15T19-30-00-manual.db
```

The script never overwrites or deletes anything: each run makes a new file, and old backups stay until you remove them yourself. `backups\` is in `.gitignore`.

Prefer doing it by hand? Stop the server, then copy the database file anywhere you like. That's all `backup.bat` does, plus a few checks.

## 3. Automatic copies before migrations

When an update brings database changes (migrations), `start.bat` copies the database to `backups\…-before-migrate.db` **before** applying them. If that copy fails, for example because the disk is full, the migration doesn't run and `start.bat` stops with an explanation.

## 4. Keep a copy somewhere else

A backup on the same disk doesn't help if that disk dies. Every so often, copy the newest file from `backups\` to a USB drive or another computer. The database contains personal data (names, emails, password hashes, workout history), so treat the copies accordingly, and don't upload them to public places.

## 5. Restore a backup

1. Run **`stop.bat`**.
2. Keep the current database, just in case: run `backup.bat`, or rename `server\prisma\workouts.db` to something like `workouts-before-restore.db`.
3. Copy the backup you want into `server\prisma\` and name it exactly like the file in `DATABASE_URL` (`workouts.db` by default). If a file named `workouts.db-wal` is left next to it from before, move it out of the folder as well.
4. Run **`start.bat`**. If the backup comes from an older version, the pending migrations are applied (after yet another automatic copy).

Phones may hold data newer than the backup. When they sync, entries the restored server doesn't know about are sent again, and anything that no longer matches shows up as a conflict for the user to decide.

## 6. Moving to another computer

1. On the old server: `stop.bat`, then `backup.bat`.
2. On the new one: install the app ([Installation](installation.md)), and run `start.bat` once so the folders are created, then `stop.bat`.
3. Copy the backup into `server\prisma\` as `workouts.db` (as in section 5), and optionally your old `server\.env` so sessions and settings carry over.
4. Run `start.bat`. The new computer has its own CA, so install its `certs\phone\workout-rootCA.crt` on every device, remove the old CA from them, and use the new IP address.
5. On the old computer, run `firewall-remove.bat`.
