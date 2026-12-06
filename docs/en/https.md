# HTTPS and certificates

[العربية](../ar/https.md) · [Documentation index](../README.md)

Devices on your network open the app at `https://<server IP>`, for example `https://192.168.1.50`. It's real HTTPS, with no warnings once a device trusts your local certificate authority. Nothing goes through the internet: no public certificate, no domain name, no tunnel.

- [1. Why HTTPS is needed](#1-why-https-is-needed)
- [2. How the pieces fit: mkcert and Caddy](#2-how-the-pieces-fit-mkcert-and-caddy)
- [3. Root CA vs server certificate](#3-root-ca-vs-server-certificate)
- [4. One-time setup on the server](#4-one-time-setup-on-the-server)
- [5. Files and where they live](#5-files-and-where-they-live)
- [6. Trust the CA on Android](#6-trust-the-ca-on-android)
- [7. iPhone, iPad and other computers](#7-iphone-ipad-and-other-computers)
- [8. When the IP changes; renewal](#8-when-the-ip-changes-renewal)
- [9. Troubleshooting HTTPS](#9-troubleshooting-https)
- [10. Security rules](#10-security-rules)
- [11. Turning HTTPS off](#11-turning-https-off)

## 1. Why HTTPS is needed

Browsers only allow the features that make the app installable and usable offline (service workers, persistent storage, *Install app*) on **secure origins**: `https://…`, or `localhost` on the device itself. A phone opening `http://192.168.1.50` gets a page that works only while connected, with no install option and no offline mode.

HTTPS also encrypts sign-ins and data on the Wi-Fi, and lets the session cookie be marked `Secure`.

Public certificates (Let's Encrypt and the like) need a domain name the internet can reach, which a private address like `192.168.1.50` isn't. So the app uses its own small certificate authority that only your devices trust.

## 2. How the pieces fit: mkcert and Caddy

```
 Phone / PC on the LAN                          The server
 ─────────────────────                          ───────────────────────────────────────────
 https://192.168.1.50  ──TLS, TCP 443──▶  Caddy (0.0.0.0:443)
                                             │  certificate: certs/workout-cert.pem
                                             │  answers private-network addresses only
                                             ▼  plain HTTP, never leaves the computer
                                          Node.js app (127.0.0.1:3000)
                                             ├─ website + service worker
                                             ├─ /api/...
                                             └─ SQLite file, in-process
```

- **mkcert** creates a private **certificate authority (CA)** on the server, the first time only, and uses it to issue the **server certificate** for `localhost` and the server's LAN address. It's a well-known tool built for exactly this kind of local use.
- **Caddy** is a web server used here only as an HTTPS proxy. It listens on port 443, presents the certificate, and forwards requests to the app on `127.0.0.1:3000`. Its configuration (`caddy/Caddyfile`) is locked down: no admin API, no automatic public certificates, no port 80, TLS 1.2 and 1.3 only, and connections from non-private addresses are dropped.
- **The app** listens on `127.0.0.1` only in this mode, so port 3000 isn't reachable from other devices. The website and the API share one address, so there's no CORS or mixed content to deal with.

`start.bat` runs both tools for you; you never call them by hand.

## 3. Root CA vs server certificate

There are two different certificates here, and confusing them is the most common mistake.

| | Root CA | Server certificate |
|---|---|---|
| What it is | Your private certificate authority. It vouches for the server certificate. | The certificate Caddy shows to browsers, for `localhost` and the LAN IP. |
| Created by | `mkcert -install`, once per server | mkcert, signed by the root CA; recreated when the IP changes |
| Public part | `rootCA.pem` in the mkcert folder; copy for devices: **`certs/phone/workout-rootCA.crt`** | `certs/workout-cert.pem` |
| Private key | **`rootCA-key.pem`** in the mkcert folder | `certs/workout-key.pem` |
| Goes on phones? | **Yes, the public `.crt` only.** That's what devices trust. | No. Phones receive it automatically when they connect. |
| Valid for | 10 years | about 2 years and 3 months, renewed automatically |

**Every installation creates its own CA.** Nothing is shared between users of this project, and no certificate or key is included in the repository. If you set up the app at a friend's house, their server gets a different CA, and their phones install theirs.

**`rootCA-key.pem` never leaves the server.** Anyone who has it can create certificates that every device trusting your CA would accept, for *any* website, including your bank's. Don't copy it to a phone, a USB stick, a cloud drive, a chat or a repository. Phones need only the public `.crt`.

To see the mkcert folder (`CAROOT`) on Windows:

```bat
mkcert -CAROOT
```

It's normally `%LOCALAPPDATA%\mkcert`. `start.bat` restricts both private keys so only your Windows account, SYSTEM and Administrators can read them.

## 4. One-time setup on the server

1. Install the tools, as in [Installation § 3](installation.md#3-install-mkcert-and-caddy):

   ```bat
   winget install --id FiloSottile.mkcert -e
   winget install --id CaddyServer.Caddy -e
   ```

2. Run `start.bat`. On the first run it:
   - creates the CA. Windows asks whether to install the "mkcert development CA" certificate: click **Yes**, so browsers on the server trust it;
   - issues `certs/workout-cert.pem` and `certs/workout-key.pem` for `localhost`, `127.0.0.1`, `::1` and the server's LAN address(es);
   - copies the CA's **public** certificate to `certs/phone/workout-rootCA.crt`;
   - starts the app and then Caddy, and checks `https://localhost` and `https://<IP>` with full certificate validation.
3. Allow other devices through the firewall: [Home network § 4](home-network.md#4-the-windows-firewall).
4. Install the CA on each device (sections 6 and 7 below).

## 5. Files and where they live

| File | What it is | Secret? |
|---|---|---|
| `%LOCALAPPDATA%\mkcert\rootCA.pem` | The CA certificate | No |
| `%LOCALAPPDATA%\mkcert\rootCA-key.pem` | The CA's private key | **Yes. Never copy it anywhere.** |
| `certs/workout-cert.pem` | The server certificate Caddy serves | No |
| `certs/workout-key.pem` | The server certificate's private key | **Yes** |
| `certs/phone/workout-rootCA.crt` | Copy of `rootCA.pem` for devices; the `.crt` name helps Android recognise it | No |
| `caddy/Caddyfile` | Proxy configuration | No |
| `logs/caddy.log` | Caddy warnings and errors | No |

`certs/`, `*.pem`, `*.key`, `*.crt`, `*.p12` and `*.pfx` are listed in `.gitignore`, so they can't be committed by accident. The website never serves anything from `certs/`.

## 6. Trust the CA on Android

Do this once per phone. Only the **public** file goes to the phone.

**1. Copy `certs\phone\workout-rootCA.crt` to the phone.** Use a USB cable (copy it into *Download*), or another private channel you control, such as sending it to yourself. Don't post it on a website or a public share.

**2. Install it as a CA certificate.** The menus differ between Android versions and phone brands. Try these, or search Settings for **"CA certificate"**:

| Phone | Path |
|---|---|
| Pixel / stock Android 11+ | *Settings → Security & privacy → More security settings → Encryption & credentials → Install a certificate → CA certificate* |
| Older stock Android | *Settings → Security → Advanced → Encryption & credentials → Install a certificate → CA certificate* |
| Samsung (One UI) | *Settings → Security and privacy → More security settings → Install from device storage → CA certificate* |
| Xiaomi / Redmi (MIUI, HyperOS) | *Settings → Passwords & security → Privacy → Encryption & credentials → Install a certificate → CA certificate* |
| Others | Search Settings for "certificate" or "credentials" |

Pick **CA certificate**, not *VPN & app user certificate* and not *Wi-Fi certificate*. Those two don't make the browser trust it.

**3. The warnings are expected.**

- Before installing, Android says something like *"Your data won't be private… a CA certificate allows its owner to monitor your traffic"*. Tap **Install anyway**. That warning applies to every user-installed CA. It's accurate in general: whoever holds the CA's private key could create certificates your phone trusts. Here that's you, and the key stays on your server.
- After installing, some phones show a persistent notification: **"Network may be monitored"** or *"Network may be monitored by an unknown third party"*. It's Android reminding you that a user CA is installed. It doesn't mean anyone is monitoring you. It goes away if you remove the CA.

**4. A screen lock is required.** Android only installs user certificates when the phone has a PIN, pattern or password, and asks you to set one if there's none. Removing the screen lock later also removes user certificates.

**5. Check it:** *Encryption & credentials → Trusted credentials → **User*** should list **mkcert development CA**.

**6. Open `https://<server IP>` in Chrome.** It should load with no warning. Then install the app: see [Installing the app](pwa-offline.md#2-install-the-app).

**Browser trust vs app trust.** Since Android 7, apps decide for themselves whether to trust certificates the user installed, and most apps don't. Browsers are different:

- **Chrome, Edge and Samsung Internet** trust user CAs for websites. The installed app (it runs inside Chrome) trusts it too.
- **Firefox for Android** doesn't by default. Use Chrome, or in Firefox open *Settings → About Firefox*, tap the logo five times, then go back to *Settings → Secret settings → Use third-party CA certificates*.
- **Other apps** (banking, messaging and so on) ignore your CA completely. That's fine: only the browser talks to this app, and it also means the CA can't affect those apps.

**To remove it:** *Encryption & credentials → Trusted credentials → User → mkcert development CA → Remove*.

## 7. iPhone, iPad and other computers

**iPhone / iPad**

1. Send `workout-rootCA.crt` to the device (AirDrop or email to yourself), and open it. iOS says *Profile Downloaded*.
2. *Settings → Profile Downloaded* (or *General → VPN & Device Management*) → **Install**.
3. Then turn on full trust: *Settings → General → About → Certificate Trust Settings* → enable **mkcert development CA**. Without this step Safari still warns.
4. Open `https://<server IP>` in **Safari**. Only Safari can install web apps on iOS.

**Another Windows PC**

1. Copy `workout-rootCA.crt` to the PC and double-click it → **Install Certificate**.
2. Choose **Current User** → *Place all certificates in the following store* → **Trusted Root Certification Authorities** → Finish, and confirm the security warning.
3. Restart the browser. Chrome and Edge use the Windows store. Firefox uses its own unless you import the file under *Settings → Privacy & Security → Certificates → View Certificates → Authorities → Import*, ticking "Trust this CA to identify websites".

**Mac**

1. Double-click `workout-rootCA.crt`. Keychain Access opens; add it to the **login** keychain.
2. Find **mkcert development CA**, open it, expand **Trust**, and set *When using this certificate* to **Always Trust**. Close the window and enter your password.

**Linux**

- Chrome / Chromium: *Settings → Privacy and security → Security → Manage certificates → Authorities → Import*, and tick "Trust this certificate for identifying websites".
- Firefox: the same *Authorities → Import* in its own certificate settings.
- System-wide (Debian/Ubuntu): copy the file to `/usr/local/share/ca-certificates/` and run `sudo update-ca-certificates`. This covers command-line tools, but not necessarily the browsers above.

**The server itself** already trusts the CA, from the first `start.bat`.

## 8. When the IP changes; renewal

The server certificate lists exact IP addresses. If the router gives the server a new address, run **`start.bat` again**, even while the app is running. It notices the certificate doesn't cover the new address, issues a new one from the same CA, restarts only Caddy, and prints the new address.

Phones **don't** need anything reinstalled, because the CA is unchanged; they only need the new address. A DHCP reservation keeps the address stable: see [Home network § 3](home-network.md#3-keep-the-ip-from-changing-dhcp-reservation).

The server certificate is renewed automatically when fewer than 30 days remain, or when it's missing, invalid, or doesn't match its key or the CA. To force a new one: `stop.bat`, delete `certs\workout-cert.pem` and `certs\workout-key.pem`, then `start.bat`.

The CA lasts 10 years. If you ever recreate it (for example after reinstalling Windows), every device has to install the new `workout-rootCA.crt`, and you should remove the old one from them.

## 9. Troubleshooting HTTPS

| Symptom | Cause and fix |
|---|---|
| `start.bat`: *mkcert and Caddy not found* | Install them (section 4), or set `MKCERT_PATH` / `CADDY_PATH` in `server\.env`. |
| *Port 443 is already used by …* | Another program (IIS, VMware, Docker, another web server) holds 443. Close it, or set `HTTPS_PORT=8443` in `server\.env`, run `firewall-allow.bat` again, and open `https://<IP>:8443`. |
| `NET::ERR_CERT_AUTHORITY_INVALID`, *Your connection is not private* | The device doesn't trust the CA, or it was installed as a "VPN & app user" or "Wi-Fi" certificate instead of a **CA certificate**. Redo section 6 or 7. On Firefox, see the note in section 6. |
| `NET::ERR_CERT_COMMON_NAME_INVALID` | The address isn't in the certificate, usually because the IP changed. Run `start.bat` again (section 8). |
| `NET::ERR_CERT_DATE_INVALID` | The device's or server's clock is wrong, or the certificate expired. Fix the clock, then run `start.bat`. |
| Page says *Daily Workout Tracker is not running on the server computer* | Caddy is up but the app isn't. Run `start.bat`, and check `logs\server.log`. |
| A timeout instead of a certificate error | That's a network problem, not HTTPS: see [Home network § 7](home-network.md#7-checklist-when-a-device-cant-connect). |
| Windows `curl` says `CRYPT_E_NO_REVOCATION_CHECK` | Windows' curl wants a revocation server, and mkcert certificates don't have one. Use `curl --ssl-no-revoke …`; it still checks the chain and the name. Browsers aren't affected. |

To see which names the certificate covers, on the server:

```bat
certutil -dump certs\workout-cert.pem | findstr /i "DNS= IP"
```

To test HTTPS from the server against the LAN address (replace the IP):

```bat
curl --ssl-no-revoke https://192.168.1.50/api/health
```

## 10. Security rules

- `rootCA-key.pem` stays on the server. If it ever leaks, remove the CA from every device, delete the mkcert folder (`mkcert -CAROOT`), run `start.bat` to create a new CA, and install the new `.crt` on your devices.
- Install the CA only on your own devices, and remove it from devices that no longer need it.
- Certificate checks are never switched off: no "proceed anyway" habits, no `--ignore-certificate-errors`, no `curl -k`. A warning means something is wrong; fix it instead.
- mkcert certificates are only valid for your devices and your network. They don't make the app safe to put on the internet. Keep it local: [Home network § 6](home-network.md#6-keeping-it-inside-your-network).
- HSTS is deliberately off, so switching back to plain HTTP later doesn't leave browsers stuck.

## 11. Turning HTTPS off

Set `HTTPS_MODE=off` in `server\.env`, then run `stop.bat` and `start.bat`. The app listens on `http://<IP>:3000` itself, without Caddy. Run `firewall-allow.bat` again so the rule opens 3000 instead of 443. Over plain HTTP, phones can't install the app or use it offline.
