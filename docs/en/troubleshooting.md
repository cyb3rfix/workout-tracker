# Troubleshooting

[العربية](../ar/troubleshooting.md) · [Documentation index](../README.md)

Start with **`status.bat`**: it says whether the app is running, at which addresses, and when the certificate expires. The logs are in the `logs\` folder:

| Log | Contains |
|---|---|
| `logs\server.log` | The app: startup, errors, refused connections. Rotated at 5 MB. |
| `logs\caddy.log` | The HTTPS proxy: certificate and connection problems. |
| `logs\setup.log` | `npm install`, the build, certificate creation and migrations. |

No passwords or keys are ever written to the logs, but they do contain usernames and IP addresses. Look through a log before posting it anywhere.

## Starting and stopping

| Symptom | What to do |
|---|---|
| `start.bat` closes immediately, or says *Node.js was not found* | Install Node.js 22 LTS from nodejs.org, then open a **new** window. |
| *Node.js 20.19+ or 22.12+ is required* | Your Node is too old (or it's 21). Install the current 22 LTS. |
| *npm install failed* | The first start needs internet. Check the connection and look at `logs\setup.log`. A proxy or antivirus may be blocking npm. |
| *Port 443 (or 3000) is already used by …* | The message names the program. Close it, or change `HTTPS_PORT` / `LAN_PORT` in `server\.env`. `start.bat` never closes other programs. |
| *mkcert and Caddy not found* | [Installation § 3](installation.md#3-install-mkcert-and-caddy). |
| `start.bat` says *RUNNING*, but the browser can't connect | Try `https://localhost` on the server first. If it works there, the problem is the network: [Home network § 7](home-network.md#7-checklist-when-a-device-cant-connect). |
| *Could not back up the database, so no migration was applied* | Free some disk space, or check that `backups\` can be written to, then start again. Your data wasn't touched. |
| After a reboot the app is gone | That's expected: it doesn't start with Windows. Run `start.bat`, or add it to `shell:startup` ([Installation § 9](installation.md#9-daily-use-start-stop-status)). |
| `stop.bat` says it's not running, but the page still loads | You may be looking at the installed app's offline copy. The header shows **Offline**. |

## Phones and other devices

| Symptom | What to do |
|---|---|
| *This site can't be reached* / timeout | A network problem: same Wi-Fi? Private profile? `firewall-allow.bat`? Guest network or AP isolation? See [Home network § 7](home-network.md#7-checklist-when-a-device-cant-connect). |
| It worked yesterday, today it times out | The server's IP probably changed. Run `status.bat` to see the current one, and set up a [DHCP reservation](home-network.md#3-keep-the-ip-from-changing-dhcp-reservation). |
| *Your connection is not private* | The device doesn't trust your CA yet: [HTTPS § 6](https.md#6-trust-the-ca-on-android) / [§ 7](https.md#7-iphone-ipad-and-other-computers). More certificate errors are in [HTTPS § 9](https.md#9-troubleshooting-https). |
| No *Install app* option | You're on `http://`, or the certificate isn't trusted. Use `https://<IP>` without warnings. On iPhone, use Safari. |
| Firefox on Android warns but Chrome doesn't | Firefox ignores user CAs by default: [HTTPS § 6](https.md#6-trust-the-ca-on-android). |

## Signing in

| Symptom | What to do |
|---|---|
| The admin can't sign in at `/login` | Admins sign in at **`/admin/login`**. |
| Forgot the admin password | Another admin can reset it under **Users**. If there's no other admin, see the [FAQ](faq.md#i-forgot-the-only-admin-password). |
| Signed out on every page load | Use one address per device, always the same (`https://<IP>`). Sign-ins don't carry over between `localhost`, the IP and `http://…:3000`. |
| Everyone was signed out at once | `JWT_SECRET` in `server\.env` changed, or the server's clock jumped. Signing in again fixes it. |
| *Too many attempts* | Sign-in is rate-limited. Wait a few minutes. |

## Sync

| Symptom | What to do |
|---|---|
| The indicator stays on **Offline** at home | The phone can't reach the server: check the address in the browser first. |
| ***n* waiting to sync** doesn't go away at home | Open Sync status (tap the indicator) and read the error; check `logs\server.log`. |
| A conflict card appears | The same entry was changed somewhere else. Choose which version to keep: [Offline § 5](pwa-offline.md#5-conflicts-and-refused-changes). |

Never use "Clear site data" while changes are waiting: it deletes them. See [Offline § 8](pwa-offline.md#8-dont-lose-unsent-workouts).

## Still stuck?

Open an issue on the repository with: Windows and Node versions, what you did, what you expected, what happened, and the relevant lines from `logs\`. Remove IP addresses, usernames and anything from `server\.env` first.
