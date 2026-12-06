# Installing the app and offline use

[العربية](../ar/pwa-offline.md) · [Documentation index](../README.md)

The app is a Progressive Web App (PWA): it installs from the browser like a normal app, with its own icon, and it keeps working without a connection. Workouts logged away from home are stored on the device and sent to the server when you're back on the home network.

- [1. Before you start](#1-before-you-start)
- [2. Install the app](#2-install-the-app)
- [3. How offline use works](#3-how-offline-use-works)
- [4. The sync indicator](#4-the-sync-indicator)
- [5. Conflicts and refused changes](#5-conflicts-and-refused-changes)
- [6. Updates](#6-updates)
- [7. Limits to know about](#7-limits-to-know-about)
- [8. Don't lose unsent workouts](#8-dont-lose-unsent-workouts)

## 1. Before you start

- The device must trust your certificate authority, and you must open the **HTTPS** address (`https://<server IP>`): see [HTTPS and certificates](https.md). Over plain `http://<IP>` the app works only online, and can't be installed.
- Sign in once while connected, and wait until the indicator says **Synced**. That's when the device has its own copy of your exercises and history.

## 2. Install the app

| Device | How |
|---|---|
| Android (Chrome) | Menu **⋮ → Install app** (or *Add to Home screen*). |
| iPhone / iPad (Safari) | **Share → Add to Home Screen**. Only Safari can install web apps on iOS. |
| Windows / Mac (Chrome or Edge) | The install icon at the right end of the address bar, or menu → *Apps → Install*. |

On iPhone, open the app from its icon afterwards, not from a Safari tab. iOS keeps separate storage for the installed app and for Safari, so sign in inside the installed app.

**Quick test:** turn on airplane mode, open the app and log a set. The header shows **Offline**, and the set is counted as waiting to sync. Turn the connection back on (at home) and it changes to **Synced**.

## 3. How offline use works

- The app's files are cached on the device by a service worker, so the app opens without a connection.
- Your exercises, today's progress and your history are kept in the browser's local database (IndexedDB), so statistics work offline too.
- Every change you make offline goes into a queue on the device. When the server can be reached again, the queue is sent in order.
- Each change has a unique ID, so if a send is interrupted and retried, the server applies it only once. Nothing is counted twice.
- You stay signed in offline. On a device where you've signed in before, the app opens with your account for up to 30 days without reaching the server. No password is stored on the device. Admin pages are online only.

Developers can find the full design (queue, idempotency, conflict policy, sync protocol) in [reference/offline-sync.md](../reference/offline-sync.md).

## 4. The sync indicator

The indicator in the header (and in the sidebar on desktop) shows the state. Tap it to open **Sync status**: the last successful sync, waiting changes, the last error, and a **Sync now** button.

| State | Meaning | What to do |
|---|---|---|
| **Synced** | Everything on this device is on the server. | Nothing. |
| **Offline** | The server can't be reached. Anything you log is kept on the device. | Nothing. It syncs on its own when you're back home. If you are home, check the Wi-Fi and that the server is running. |
| **Syncing…** | Sending right now. | Wait. |
| ***n* waiting to sync** | Changes are waiting to be sent. If it stays like this while you're home, sending keeps failing. | Open Sync status and read the error; check `logs\server.log` on the server. |
| **Sync problem** | A change needs your decision (next section), or sending failed. | Open Sync status. |

## 5. Conflicts and refused changes

- **Conflict:** the same entry was changed on two devices, or your statistics were reset on another device while this one had unsent changes. The app shows both versions; choose **Keep the server's** or **Keep mine**. Nothing is overwritten silently.
- **Refused:** the server will never accept a change, for example an entry for an exercise that has since been removed, or a future date. The reason is shown; **Discard my change**, then enter it again differently if needed.
- **"Sign in again to sync":** your session expired. Sign in; the waiting changes are kept and then sent.

## 6. Updates

When a new version is installed on the server, the app downloads it in the background and shows **A new version of the app is ready** with an **Update now** button. It never switches in the middle of an entry, and unsent changes are kept across the update.

## 7. Limits to know about

- **iPhone / Safari:** Safari may delete website data for sites you haven't used for about a week of browsing. That applies to Safari tabs, not to apps added to the Home Screen. iOS has no background sync either: changes are sent when you open the app.
- **Private or incognito windows** lose everything when closed, and some don't allow local storage at all. The app then works only while connected and says so.
- **Storage full:** saving shows a clear error rather than pretending it worked.
- **Several tabs** are fine. One tab syncs and the others follow.
- **Device clock:** the order of changes comes from the server, not the device clock. The device's date only decides which day "today" is, and the server rejects future days.

## 8. Don't lose unsent workouts

Until the indicator says **Synced**, offline changes exist **only on that device**. They're not on the server and not in your backups yet. So, while anything is pending:

- don't use **Clear site data** / **Clear storage** for the site, or clear the browser's data;
- don't uninstall the installed app;
- don't sign out unless you have to. Unsent changes are kept and sent the next time the same account signs in, but nothing is sent while you're signed out.

If something seems stuck, use **Sync now**, check the server, and look at Sync status. Removing a stuck service worker (DevTools → Application → Service workers → *Unregister*) is safe, because your data is in IndexedDB, not in the service worker. Clearing site data is not.
