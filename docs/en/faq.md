# FAQ

[العربية](../ar/faq.md) · [Documentation index](../README.md)

### Do I need internet?

Only for the first start (to download dependencies) and for updates. After that, the server and every device work with no internet at all, as long as they're on the same home network.

### Can I use it away from home?

You can **log** workouts away from home: the installed app works offline and syncs when you're back on the home Wi-Fi ([Offline use](pwa-offline.md)). You can't **reach the server** from outside, on purpose. Don't open router ports or use tunnels to change that ([Home network § 6](home-network.md#6-keeping-it-inside-your-network)).

### Does the server computer have to stay on?

Only while people want to sync or use the app online. Phones with the installed app keep working offline when it's off, and catch up when it's back.

### Is my data sent anywhere?

No. There is no analytics, no telemetry and no cloud service. Data stays in the SQLite file on your server and in the browsers of your devices.

### How do I make someone an admin?

You can't through the app. Registration always creates normal users, and no screen or API turns a user into an admin. That's deliberate, so a stolen user account can never escalate. The admin is created once, by the first start.

### I forgot the only admin password

The app has no "forgot password" for admins (there's no email on a home network), and an admin can only reset normal users' passwords. You can set a new admin password from the server itself:

1. `stop.bat`, then `backup.bat`.
2. Open a terminal in the project's `server` folder and run (replace `admin` and `new-password-here`):

   ```bat
   npx tsx --env-file=.env -e "import('@prisma/client').then(async ({ PrismaClient }) => { const { hashPassword } = await import('./src/lib/password.ts'); const p = new PrismaClient(); const r = await p.user.updateMany({ where: { role: 'ADMIN', username: 'admin' }, data: { passwordHash: await hashPassword('new-password-here'), tokenVersion: { increment: 1 } } }); console.log(r.count === 1 ? 'Admin password changed.' : 'No admin with that username.'); await p.$disconnect(); })"
   ```

3. `start.bat`, and sign in at `/admin/login` with the new password.

It changes only that admin's password and signs out their other sessions. Since anyone who can run commands on the server can do this, keep the server computer itself protected with a Windows password.

### Can users reset their own forgotten password?

Not by email. An admin sets a new one under **Users → reset password**, and the user can change it afterwards under **Settings**.

### Why does the phone say "Network may be monitored"?

Because a user CA certificate is installed. It's a standard Android reminder, not a sign that anyone is watching: [HTTPS § 6](https.md#6-trust-the-ca-on-android).

### Can I use my own domain name or a real certificate?

The project is set up for a private network with a private CA. If you have your own reverse proxy and certificate, you can run the app without Caddy (`HTTPS_MODE=off`, `COOKIE_SECURE=true`, `TRUST_PROXY` set to match your proxy), but that setup isn't covered by these guides.

### Can I use PostgreSQL instead of SQLite?

Yes, with some work: [reference/internals.md](../reference/internals.md#switching-to-postgresql). SQLite is plenty for a household.

### How many users can it handle?

It's built for a household or a small group. A few dozen users on one SQLite file is no problem.

### Does it run on a Raspberry Pi or Linux server?

Probably, with Node.js 22, mkcert and Caddy installed, using `start.sh`. It hasn't been tested as thoroughly as Windows.

### What does "Reset statistics" do?

It deletes your own logged sets and targets so your statistics start from zero. Your account and the exercises stay. It can't be undone, except by restoring a server backup. Details: [reference/internals.md](../reference/internals.md#resetting-statistics-user).

### Is there a license?

Not yet: the repository doesn't include a license file. Until one is added, normal copyright applies. Ask the owner before reusing the code outside your own use.
