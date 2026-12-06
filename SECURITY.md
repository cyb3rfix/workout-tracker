# Security policy

## Scope

Daily Workout Tracker is designed to run on a **private home network only**: the app refuses connections from public internet addresses, the firewall rule admits only the local subnet, and HTTPS uses a certificate authority created by each installation. Reports about weaknesses in that model are welcome, for example authentication or authorization bypasses, ways around the LAN-only checks, sync or data-isolation issues between users, or anything that could leak a private key or secret.

Out of scope: problems that only appear after exposing the app to the internet (port forwarding, tunnels, a VPS), which the documentation advises against, and the public default admin password `admin`, which is documented and must be changed at the first sign-in.

## Reporting a vulnerability

Please **don't open a public issue** for a security problem.

- Use GitHub's private reporting: the **Security** tab of this repository → **Report a vulnerability**.
- If that option isn't available, open an issue that only asks for a private contact, without any details of the problem.

Include the version or commit, the steps to reproduce, and the impact you expect. Remove real IP addresses, usernames and anything from `server/.env` before sending logs.

## Supported versions

Only the latest version on the default branch receives fixes.

## Keeping your installation safe

- Change the default admin password at the first sign-in.
- Never copy the CA's private key (`rootCA-key.pem` in the mkcert folder, `%LOCALAPPDATA%\mkcert` on Windows) off the server, or the server key in `certs/`. Only `certs/phone/workout-rootCA.crt` goes on devices.
- Keep `server/.env`, databases, certificates, logs and backups out of any repository.
- Don't forward router ports to the app or expose it through tunnels or a VPS.
