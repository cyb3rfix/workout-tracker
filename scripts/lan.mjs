#!/usr/bin/env node
/**
 * LAN launcher for the Daily Workout Tracker: start | stop | status | backup | port
 *
 * Runs one Node process (web app + API on a single port). SQLite is embedded, so there is no separate
 * database service to manage.
 *
 * HTTPS_MODE=caddy (default): the app listens on 127.0.0.1 only, and Caddy serves it to the local network
 * over HTTPS on port 443 with a certificate from mkcert (a local certificate authority that lives on this
 * computer). Phones need HTTPS to install the app and use it offline. See docs/en/https.md.
 * HTTPS_MODE=off: the app itself listens on 0.0.0.0:<LAN_PORT> over plain HTTP, as before.
 *
 * Uses only Node built-ins: it must work before `npm install` has ever run.
 * Safety rules: it only ever stops the processes recorded in run/server.pid and run/caddy.pid after
 * confirming each one is this app's; it never kills by image name and never touches the database file
 * or any key except the site key it creates (certs/workout-key.pem).
 */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = path.join(ROOT, 'server');
const CLIENT = path.join(ROOT, 'client');
const RUN_DIR = path.join(ROOT, 'run');
const LOG_DIR = path.join(ROOT, 'logs');
const PID_FILE = path.join(RUN_DIR, 'server.pid');
const STOP_FILE = path.join(RUN_DIR, 'stop.request');
const ENV_FILE = path.join(SERVER, '.env');
const ENV_EXAMPLE = path.join(SERVER, '.env.example');
const SERVER_LOG = path.join(LOG_DIR, 'server.log');
const SETUP_LOG = path.join(LOG_DIR, 'setup.log');
/** Database copies made by `backup` and before migrations. Git-ignored; nothing here is ever deleted. */
const BACKUP_DIR = path.join(ROOT, 'backups');
const ENTRY = path.join(SERVER, 'dist', 'src', 'index.js');
const IS_WIN = process.platform === 'win32';
const FIREWALL_RULE = 'Daily Workout Tracker (LAN)';
const APP_ID = 'daily-workout-tracker';

// HTTPS (Caddy + mkcert). certs/ is git-ignored; the CA's private key never leaves mkcert's own folder.
const CERT_DIR = path.join(ROOT, 'certs');
const CERT_FILE = path.join(CERT_DIR, 'workout-cert.pem');
const KEY_FILE = path.join(CERT_DIR, 'workout-key.pem');
/** Public copy of the CA certificate (rootCA.pem) to install on phones. Never the CA key. */
const PHONE_CA = path.join(CERT_DIR, 'phone', 'workout-rootCA.crt');
const CADDYFILE = path.join(ROOT, 'caddy', 'Caddyfile');
const CADDY_PID_FILE = path.join(RUN_DIR, 'caddy.pid');
/** Caddy's own data/config folder, so it never writes into the user's global Caddy folders. */
const CADDY_HOME = path.join(RUN_DIR, 'caddy');
const CADDY_LOG = path.join(LOG_DIR, 'caddy.log');
/** Renew the site certificate this long before it expires. */
const RENEW_BEFORE_MS = 30 * 86_400_000;

// ---------------------------------------------------------------- output helpers

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const green = paint('32');
const red = paint('31');
const yellow = paint('33');
const bold = paint('1');
const dim = paint('2');
const LINE = '====================================';

function banner() {
  console.log(LINE);
  console.log('       DAILY WORKOUT TRACKER');
  console.log(LINE);
  console.log();
}
const step = (msg) => process.stdout.write(`  ${msg} ... `);
const ok = (msg = 'OK') => console.log(green(msg));
const warn = (msg) => console.log(`  ${yellow('WARNING:')} ${msg}`);
function fail(msg, hint, status = 'NOT RUNNING') {
  console.log(red('FAILED'));
  console.log();
  console.log(`  ${red('ERROR:')} ${msg}`);
  if (hint) console.log(`  ${hint}`);
  console.log();
  console.log(`Status: ${red(status)}`);
  console.log(LINE);
  process.exit(1);
}

function log(file, text) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.appendFileSync(file, `[${new Date().toISOString()}] ${text}\n`);
}

function tail(file, lines = 15) {
  try {
    return fs.readFileSync(file, 'utf8').trimEnd().split(/\r?\n/).slice(-lines).map((l) => `    ${l}`).join('\n');
  } catch {
    return '    (no log output)';
  }
}

// ---------------------------------------------------------------- configuration

function parseEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = raw.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

/** Process environment wins over server/.env, which wins over the defaults. */
function settings() {
  const env = parseEnv(ENV_FILE);
  const pick = (key, fallback) => process.env[key] ?? env[key] ?? fallback;
  const port = Number(pick('LAN_PORT', '3000'));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`LAN_PORT must be a number between 1 and 65535 (got "${pick('LAN_PORT')}")`);
  const mode = String(pick('HTTPS_MODE', 'caddy')).trim().toLowerCase();
  if (mode !== 'caddy' && mode !== 'off') throw new Error(`HTTPS_MODE must be "caddy" or "off" (got "${pick('HTTPS_MODE')}")`);
  const httpsPort = Number(pick('HTTPS_PORT', '443'));
  if (!Number.isInteger(httpsPort) || httpsPort < 1 || httpsPort > 65535 || httpsPort === port) {
    throw new Error(`HTTPS_PORT must be a port number other than LAN_PORT (got "${pick('HTTPS_PORT')}"). To turn HTTPS off, set HTTPS_MODE=off`);
  }
  const caddy = mode === 'caddy';
  return {
    env,
    port,
    caddy,
    httpsPort,
    // Behind Caddy the app is internal: only Caddy (on this computer) talks to it.
    host: caddy ? '127.0.0.1' : pick('LAN_HOST', '0.0.0.0'),
    databaseUrl: pick('DATABASE_URL', 'file:./workouts.db'),
  };
}

function safeSettings() {
  try {
    return settings();
  } catch {
    return null;
  }
}

function databaseFile(databaseUrl) {
  if (!databaseUrl.startsWith('file:')) return null;
  return path.resolve(SERVER, 'prisma', databaseUrl.slice(5));
}

/** The build tool (Vite 8) needs Node ^20.19 or >=22.12; 21.x is not supported. */
const nodeSupported = (major, minor) => major > 22 || (major === 22 && minor >= 12) || (major === 20 && minor >= 19);

/**
 * Copies the SQLite file (and a -wal file, if any) to backups/<name>-<time>-<reason>.db. Only called while the
 * server is stopped, so the copy is consistent. Never overwrites or deletes anything; returns the new path.
 */
function backupDatabase(dbFile, reason) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const base = path.join(BACKUP_DIR, `${path.basename(dbFile, path.extname(dbFile))}-${stamp}-${reason}`);
  let dest = `${base}.db`;
  for (let n = 2; fs.existsSync(dest) || fs.existsSync(`${dest}-wal`); n++) dest = `${base}-${n}.db`;
  fs.copyFileSync(dbFile, dest, fs.constants.COPYFILE_EXCL);
  if (fs.existsSync(`${dbFile}-wal`)) fs.copyFileSync(`${dbFile}-wal`, `${dest}-wal`, fs.constants.COPYFILE_EXCL);
  if (fs.statSync(dest).size !== fs.statSync(dbFile).size) throw new Error(`the copy ${dest} is incomplete`);
  return dest;
}

// ---------------------------------------------------------------- processes

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/** Command line of a running process, used to make sure a PID was not reused by another program. */
function commandLine(pid) {
  const r = IS_WIN
    ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}").CommandLine`], { encoding: 'utf8', windowsHide: true })
    : spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
  return (r.stdout ?? '').trim();
}

const looksLikeOurServer = (cmd) => cmd.replace(/\\/g, '/').includes('dist/src/index.js');

function readPidFile() {
  try {
    const data = JSON.parse(fs.readFileSync(PID_FILE, 'utf8'));
    return Number.isInteger(data.pid) ? data : null;
  } catch {
    return null;
  }
}

function health(port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          const json = JSON.parse(body);
          resolve(json.app === APP_ID ? { status: res.statusCode, ...json } : null);
        } catch {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

/** The running instance of this app, if any: { pid, port, verified }. Cleans up stale PID files. */
async function findRunning() {
  const rec = readPidFile();
  if (rec && isAlive(rec.pid)) {
    const h = await health(rec.port);
    if (h && h.pid === rec.pid) return { ...rec, verified: true, health: h };
    if (looksLikeOurServer(commandLine(rec.pid))) return { ...rec, verified: true, health: h };
  }
  if (rec) fs.rmSync(PID_FILE, { force: true }); // stale: process gone or the PID now belongs to something else
  // A copy started without the launcher (or whose PID file was deleted) still identifies itself.
  const { port } = settings();
  const h = await health(port);
  if (h?.pid && isAlive(h.pid)) return { pid: h.pid, port, verified: true, health: h, orphan: true };
  return null;
}

/** Does anything accept TCP connections on this port? Catches listeners on other address families. */
function answers(port, host) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host, timeout: 1000 });
    sock.once('connect', () => (sock.destroy(), resolve(true)));
    sock.once('timeout', () => (sock.destroy(), resolve(false)));
    sock.once('error', () => resolve(false));
  });
}

/**
 * Windows lets a second program bind 0.0.0.0:<port> while another one listens on [::]:<port>,
 * so a successful test-listen alone is not proof the port is free: also try connecting to it.
 */
async function portFree(port, host) {
  if ((await answers(port, '127.0.0.1')) || (await answers(port, '::1'))) return false;
  return canListen(port, host);
}

function canListen(port, host) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', (e) => resolve(e.code === 'EADDRINUSE' || e.code === 'EACCES' ? false : true));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, host);
  });
}

/** Best-effort "who is using this port" for the error message. Never used to kill anything. */
function portOwner(port) {
  try {
    if (IS_WIN) {
      const out = spawnSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true }).stdout ?? '';
      const line = out.split(/\r?\n/).find((l) => /LISTENING/i.test(l) && new RegExp(`:${port}\\s`).test(l));
      const pid = line?.trim().split(/\s+/).pop();
      if (!pid) return null;
      const name = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true }).stdout?.split(',')[0]?.replace(/"/g, '');
      return `${name || 'unknown program'} (PID ${pid})`;
    }
    const out = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).stdout ?? '';
    const row = out.split('\n')[1]?.trim().split(/\s+/);
    return row ? `${row[0]} (PID ${row[1]})` : null;
  } catch {
    return null;
  }
}

/**
 * How to run npm without `shell: true` (deprecated, and unsafe with arguments): prefer the npm that
 * ships next to this node.exe, fall back to cmd.exe on Windows.
 */
function npmCommand(args) {
  const cli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (fs.existsSync(cli)) return [process.execPath, [cli, ...args]];
  if (IS_WIN) return ['cmd.exe', ['/d', '/s', '/c', `npm ${args.join(' ')}`]];
  return ['npm', args];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- network info

const VIRTUAL = /vethernet|virtualbox|vmware|hyper-v|wsl|docker|vbox|loopback|tailscale|zerotier|hamachi|npcap|bluetooth/i;

function lanAddresses() {
  const found = [];
  for (const [name, infos] of Object.entries(os.networkInterfaces())) {
    for (const i of infos ?? []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      const [a, b] = i.address.split('.').map(Number);
      const priv = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
      if (priv) found.push({ address: i.address, name, virtual: VIRTUAL.test(name) });
    }
  }
  const rank = (x) => (x.virtual ? 2 : x.address.startsWith('192.168.') ? 0 : 1);
  return found.sort((x, y) => rank(x) - rank(y));
}

function ps(command) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  return r.status === 0 ? (r.stdout ?? '').trim() : null;
}

/** The ports other devices must reach: Caddy's HTTPS port, or the app's own port when HTTPS is off. */
const publicPorts = (cfg) => (cfg.caddy ? [cfg.httpsPort] : [cfg.port]);

/** Windows only: warnings about things that would stop phones/PCs from reaching the server. */
function firewallWarnings(cfg, caddyExe = null) {
  if (!IS_WIN) return [];
  const warnings = [];
  const profiles = ps('Get-NetConnectionProfile | ForEach-Object { "$($_.InterfaceAlias)|$($_.NetworkCategory)" }');
  if (profiles) {
    for (const row of profiles.split(/\r?\n/).filter(Boolean)) {
      const [alias, category] = row.split('|');
      if (category === 'Public' && !VIRTUAL.test(alias)) {
        warnings.push(`Network "${alias}" is set to Public. The firewall rule only allows Private networks.\n    If this is your home/office network: Settings > Network & internet > ${alias} > Network profile type > Private.`);
      }
    }
  }
  const rule = ps(`Get-NetFirewallRule -DisplayName '${FIREWALL_RULE}' -ErrorAction SilentlyContinue | Where-Object Enabled -eq 'True' | Get-NetFirewallPortFilter | Select-Object -ExpandProperty LocalPort`);
  if (!rule) {
    warnings.push('No firewall rule allows other devices in yet. Run firewall-allow.bat once (it asks for administrator rights).');
  } else {
    const allowed = rule.split(/[\s,]+/);
    const needed = publicPorts(cfg).map(String);
    for (const p of needed) {
      if (!allowed.includes(p)) warnings.push(`The firewall rule allows port ${allowed.join(',')}, but devices connect to ${p}. Run firewall-allow.bat again.`);
    }
    const extra = allowed.filter((p) => !needed.includes(p));
    if (extra.length) warnings.push(`The firewall rule still opens port ${extra.join(',')}, which is no longer needed. Run firewall-allow.bat again to close it.`);
  }
  // A Block rule for the program that listens overrides the allow rule; an Allow rule on Public networks
  // (Windows creates one if "Public" was ticked in its pop-up) would expose the app on cafe/hotel Wi-Fi.
  const program = cfg.caddy ? caddyExe : process.execPath;
  const label = cfg.caddy ? 'Caddy' : 'Node.js';
  if (program) {
    const exe = program.replace(/'/g, "''");
    const rows = ps(`Get-NetFirewallApplicationFilter -Program '${exe}' -ErrorAction SilentlyContinue | Get-NetFirewallRule | Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' } | ForEach-Object { "$($_.Action)|$($_.Profile)|$($_.DisplayName)" }`);
    for (const row of (rows ?? '').split(/\r?\n/).filter(Boolean)) {
      const [action, profile, name] = row.split('|');
      const onPrivate = /Any|Private/i.test(profile);
      if (action === 'Block' && onPrivate) {
        warnings.push(`Windows Firewall has a BLOCK rule for ${label} ("${name}"), which overrides the allow rule.\n    Remove it in "Windows Defender Firewall with Advanced Security" > Inbound Rules, then start again.`);
      } else if (action === 'Allow' && /Any|Public/i.test(profile)) {
        warnings.push(`Windows Firewall has an ALLOW rule for ${label} on Public networks ("${name}"). It lets other people on public Wi-Fi reach this computer.\n    Delete it in "Windows Defender Firewall with Advanced Security" > Inbound Rules; firewall-allow.bat already allows what is needed.`);
      }
    }
  }
  return [...new Set(warnings)]; // Windows often creates one rule per protocol (TCP + UDP)
}

// ---------------------------------------------------------------- HTTPS: tools, address, certificate, Caddy

/** Finds a tool: <NAME>_PATH in server/.env or the environment, then PATH, then winget's install folder. */
function findTool(name, envKey, wingetPrefix, env = {}) {
  const exe = IS_WIN ? `${name}.exe` : name;
  const candidates = [];
  const explicit = process.env[envKey] ?? env[envKey];
  if (explicit) candidates.push(path.resolve(explicit));
  const where = spawnSync(IS_WIN ? 'where.exe' : 'which', [name], { encoding: 'utf8', windowsHide: true });
  if (where.status === 0) candidates.push(...where.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
  if (IS_WIN && process.env.LOCALAPPDATA) {
    // winget adds this folder to PATH, but a window opened before the install does not see that yet.
    const pkgs = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
    try {
      for (const dir of fs.readdirSync(pkgs)) if (dir.startsWith(wingetPrefix)) candidates.push(path.join(pkgs, dir, exe));
    } catch {
      /* winget not used */
    }
    candidates.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', exe));
  }
  return candidates.find((c) => {
    try {
      return fs.statSync(c).isFile();
    } catch {
      return false;
    }
  }) ?? null;
}

function toolVersion(exe, args) {
  const r = spawnSync(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  if (r.status !== 0) return null;
  return (r.stdout || r.stderr).trim().split(/\r?\n/)[0].split(' ')[0];
}

function httpsTools(env) {
  const mkcert = findTool('mkcert', 'MKCERT_PATH', 'FiloSottile.mkcert_', env);
  const caddy = findTool('caddy', 'CADDY_PATH', 'CaddyServer.Caddy_', env);
  return { mkcert, caddy };
}

const INSTALL_HINT = [
  'Install the missing tool(s) once from their official releases, then run start again:',
  '    winget install --id FiloSottile.mkcert -e --scope user',
  '    winget install --id CaddyServer.Caddy -e --scope user',
  '  (or download them from https://github.com/FiloSottile/mkcert and https://github.com/caddyserver/caddy).',
  '  To run without HTTPS instead, set HTTPS_MODE=off in server/.env. Details: docs/en/https.md',
].join('\n');

/**
 * This computer's address on the home network: the source address of its default route (the Wi-Fi or
 * Ethernet card that reaches the router), falling back to the first real private adapter.
 * Find-NetRoute only consults the routing table; it sends nothing.
 */
function primaryLanIp() {
  const candidates = lanAddresses().filter((a) => !a.virtual).map((a) => a.address);
  if (IS_WIN) {
    const routed = ps("(Find-NetRoute -RemoteIPAddress 1.1.1.1 -ErrorAction SilentlyContinue | Where-Object IPAddress | Select-Object -First 1).IPAddress");
    if (routed && candidates.includes(routed)) return routed;
  }
  return candidates[0] ?? null;
}

/** Every name the certificate must cover, and the HTTPS sites Caddy serves. */
function httpsNames() {
  const primary = primaryLanIp();
  const lan = [...new Set([primary, ...lanAddresses().filter((a) => !a.virtual).map((a) => a.address)].filter(Boolean))];
  return { primary, lan, certNames: ['localhost', '127.0.0.1', '::1', ...lan], siteHosts: ['localhost', '127.0.0.1', ...lan] };
}

const httpsUrl = (host, port) => `https://${host}${port === 443 ? '' : `:${port}`}`;

function caRoot(mkcert) {
  const r = spawnSync(mkcert, ['-CAROOT'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** Restricts a private key file to the current user (plus SYSTEM and Administrators on Windows). */
function protectKey(file) {
  if (!fs.existsSync(file)) return;
  if (!IS_WIN) {
    fs.chmodSync(file, 0o600);
    return;
  }
  const me = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : process.env.USERNAME;
  spawnSync('icacls', [file, '/inheritance:r', '/grant:r', `${me}:F`, '*S-1-5-18:F', '*S-1-5-32-544:F'], { windowsHide: true, stdio: 'ignore' });
}

/** Why the site certificate cannot be used as it is, or null when it is fine. Never prints key material. */
function certProblem(certFile, keyFile, caPem, names) {
  if (!fs.existsSync(certFile) || !fs.existsSync(keyFile)) return 'not created yet';
  let cert;
  try {
    cert = new crypto.X509Certificate(fs.readFileSync(certFile));
  } catch {
    return 'unreadable';
  }
  const ca = new crypto.X509Certificate(caPem);
  if (!cert.checkIssued(ca) || !cert.verify(ca.publicKey)) return "not issued by this computer's local CA";
  const left = Date.parse(cert.validTo) - Date.now();
  if (Date.parse(cert.validFrom) > Date.now()) return 'not valid yet (check the clock)';
  if (left < RENEW_BEFORE_MS) return left < 0 ? 'expired' : 'expires soon';
  // Names are checked against the Subject Alternative Names only (browsers ignore the Common Name).
  for (const n of names) {
    const covered = net.isIP(n) ? cert.checkIP(n) : cert.checkHost(n, { subject: 'never' });
    if (!covered) return `does not cover ${n} (the network address changed?)`;
  }
  try {
    const key = crypto.createPublicKey(crypto.createPrivateKey(fs.readFileSync(keyFile)));
    if (!key.export({ type: 'spki', format: 'der' }).equals(cert.publicKey.export({ type: 'spki', format: 'der' }))) return 'key does not match';
  } catch {
    return 'key unreadable';
  }
  return null;
}

function certInfo(file = CERT_FILE) {
  try {
    const c = new crypto.X509Certificate(fs.readFileSync(file));
    return { validTo: new Date(c.validTo), fingerprint: c.fingerprint256 };
  } catch {
    return null;
  }
}

/**
 * Makes sure the local CA exists and is trusted here, the site certificate covers every current name, and
 * phones have a fresh copy of the CA certificate. Returns { caPem, changed }. Exits with an error otherwise.
 */
function ensureCertificate(tools, names) {
  step('Local certificate authority (mkcert)');
  let root = caRoot(tools.mkcert);
  if (!root) fail('mkcert -CAROOT failed.', 'Reinstall mkcert (docs/en/https.md).');
  let caFile = path.join(root, 'rootCA.pem');
  if (!fs.existsSync(caFile)) {
    // First run: create the CA and trust it for this Windows user. Windows shows a confirmation dialog.
    console.log(yellow('CREATING'));
    console.log(`    ${yellow('Windows will ask whether to install the "mkcert development CA" certificate: click Yes.')}`);
    const r = spawnSync(tools.mkcert, ['-install'], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: false });
    root = caRoot(tools.mkcert);
    caFile = path.join(root ?? '', 'rootCA.pem');
    if (r.status !== 0 || !fs.existsSync(caFile)) fail('Could not create the local certificate authority.', 'Run "mkcert -install" in a terminal to see why (docs/en/https.md).');
    step('Local certificate authority (mkcert)');
  }
  // The CA's private key signs certificates every device trusts: keep it readable by this user only.
  protectKey(path.join(root, 'rootCA-key.pem'));
  const caPem = fs.readFileSync(caFile);
  ok();

  step('Site certificate');
  let changed = false;
  const problem = certProblem(CERT_FILE, KEY_FILE, caPem, names.certNames);
  if (problem) {
    process.stdout.write(yellow(`${problem} - creating a new one`) + ' ... ');
    fs.mkdirSync(CERT_DIR, { recursive: true });
    // Write next to the old files first: a failure leaves the working certificate untouched.
    const tmpCert = `${CERT_FILE}.new`;
    const tmpKey = `${KEY_FILE}.new`;
    log(SETUP_LOG, `$ mkcert -cert-file ${path.relative(ROOT, tmpCert)} -key-file ${path.relative(ROOT, tmpKey)} ${names.certNames.join(' ')}`);
    const fd = fs.openSync(SETUP_LOG, 'a');
    const r = spawnSync(tools.mkcert, ['-cert-file', tmpCert, '-key-file', tmpKey, ...names.certNames], { stdio: ['ignore', fd, fd], windowsHide: true });
    fs.closeSync(fd);
    protectKey(tmpKey);
    const bad = r.status === 0 ? certProblem(tmpCert, tmpKey, caPem, names.certNames) : `mkcert exited with code ${r.status}`;
    if (bad) {
      fs.rmSync(tmpCert, { force: true });
      fs.rmSync(tmpKey, { force: true });
      fail(`Could not create the certificate (${bad}).`, `Details:\n${tail(SETUP_LOG)}`);
    }
    fs.renameSync(tmpCert, CERT_FILE);
    fs.renameSync(tmpKey, KEY_FILE);
    protectKey(KEY_FILE);
    changed = true;
  }
  const info = certInfo();
  ok(`OK (valid until ${info.validTo.toISOString().slice(0, 10)}; ${names.certNames.join(', ')})`);

  // Phones need the CA certificate (public), never its key. Keep the copy identical to the current CA.
  fs.mkdirSync(path.dirname(PHONE_CA), { recursive: true });
  if (!fs.existsSync(PHONE_CA) || !fs.readFileSync(PHONE_CA).equals(caPem)) fs.copyFileSync(caFile, PHONE_CA);

  if (IS_WIN) {
    const thumb = new crypto.X509Certificate(caPem).fingerprint.replace(/:/g, '');
    const trusted = ps(`[bool](Get-ChildItem Cert:\\CurrentUser\\Root, Cert:\\LocalMachine\\Root | Where-Object Thumbprint -eq '${thumb}')`);
    if (trusted === 'False') warn('This computer does not trust the local CA yet, so browsers here will warn. Run "mkcert -install" once.');
  }
  return { caPem, changed };
}

const looksLikeOurCaddy = (cmd) => {
  const c = cmd.replace(/\\/g, '/').toLowerCase();
  return /caddy(\.exe)?"?\s+run\b/.test(c) && c.includes(CADDYFILE.replace(/\\/g, '/').toLowerCase());
};

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** PID of whatever listens on a TCP port (best effort, for identification only). */
function listenerPid(port) {
  if (!IS_WIN) return null;
  const out = spawnSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true }).stdout ?? '';
  const line = out.split(/\r?\n/).find((l) => /LISTENING/i.test(l) && new RegExp(`:${port}\\s`).test(l));
  const pid = Number(line?.trim().split(/\s+/).pop());
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

/** This project's running Caddy, if any: { pid, sites, cert } (identity confirmed by its command line). */
function findCaddy(httpsPort) {
  const rec = readJson(CADDY_PID_FILE);
  if (rec && Number.isInteger(rec.pid) && isAlive(rec.pid) && looksLikeOurCaddy(commandLine(rec.pid))) return rec;
  if (rec) fs.rmSync(CADDY_PID_FILE, { force: true });
  // Started earlier but its PID file is gone: recognise it by the port and its command line.
  const pid = httpsPort ? listenerPid(httpsPort) : null;
  if (pid && looksLikeOurCaddy(commandLine(pid))) return { pid, orphan: true };
  return null;
}

async function stopCaddy(rec) {
  // Re-check identity right before stopping this one PID. Caddy keeps no state to flush: certificates are files.
  if (!isAlive(rec.pid) || !looksLikeOurCaddy(commandLine(rec.pid))) {
    fs.rmSync(CADDY_PID_FILE, { force: true });
    return true;
  }
  try {
    process.kill(rec.pid);
  } catch {
    /* exited meanwhile */
  }
  for (let i = 0; i < 40 && isAlive(rec.pid); i++) await sleep(250);
  if (isAlive(rec.pid)) return false;
  fs.rmSync(CADDY_PID_FILE, { force: true });
  return true;
}

/** GET /api/health over HTTPS, verifying the certificate against the local CA (and the IP/name in it). */
function httpsHealth(host, port, ca, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const req = https.get({ host, port, path: '/api/health', ca, servername: net.isIP(host) ? undefined : host, timeout: timeoutMs, agent: false }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          const json = JSON.parse(body);
          resolve(json.app === APP_ID ? { ok: true, status: res.statusCode, hasPid: 'pid' in json } : { ok: false, error: `unexpected answer (HTTP ${res.statusCode})` });
        } catch {
          resolve({ ok: false, error: `unexpected answer (HTTP ${res.statusCode})` });
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', (e) => resolve({ ok: false, error: e.code ?? e.message }));
  });
}

/**
 * Starts Caddy in front of the app, or restarts it when the certificate or the address changed.
 * Returns { pid, sites } or an { error } for the caller to report.
 */
async function ensureCaddy(cfg, tools, names, caPem, certChanged) {
  const sites = names.siteHosts.map((h) => `https://${h}:${cfg.httpsPort}`);
  const fingerprint = certInfo()?.fingerprint;
  const config = crypto.createHash('sha256').update(fs.readFileSync(CADDYFILE)).digest('hex');
  const running = findCaddy(cfg.httpsPort);
  const same =
    running && !running.orphan && running.fingerprint === fingerprint && running.config === config && running.upstream === cfg.port && JSON.stringify(running.sites) === JSON.stringify(sites);
  if (running && same && !certChanged) {
    step('HTTPS proxy (Caddy)');
    ok(`RUNNING (PID ${running.pid})`);
    return { pid: running.pid, sites };
  }
  if (running) {
    step('Restarting HTTPS proxy (address, certificate or settings changed)');
    if (!(await stopCaddy(running))) return { error: `The previous Caddy (PID ${running.pid}) did not stop.` };
    ok();
  }

  step('Starting HTTPS proxy (Caddy)');
  if (!(await portFree(cfg.httpsPort, '0.0.0.0'))) {
    const owner = portOwner(cfg.httpsPort);
    return {
      error: `Port ${cfg.httpsPort} is already used by ${owner ?? 'another program'}.`,
      hint: `That program was NOT stopped. Close it, or use another port: set HTTPS_PORT=<number> in server/.env (and run firewall-allow.bat again).`,
    };
  }
  fs.mkdirSync(CADDY_HOME, { recursive: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  rotate(CADDY_LOG);
  const out = fs.openSync(CADDY_LOG, 'a');
  const slash = (p) => p.replace(/\\/g, '/');
  const child = spawn(tools.caddy, ['run', '--config', CADDYFILE, '--adapter', 'caddyfile'], {
    cwd: ROOT,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', out, out],
    env: {
      ...process.env,
      WT_SITES: sites.join(', '),
      WT_CERT: slash(CERT_FILE),
      WT_KEY: slash(KEY_FILE),
      WT_DEFAULT_SNI: names.primary ?? 'localhost',
      WT_UPSTREAM: `127.0.0.1:${cfg.port}`,
      XDG_DATA_HOME: CADDY_HOME,
      XDG_CONFIG_HOME: CADDY_HOME,
    },
  });
  fs.closeSync(out);
  let exited = null;
  child.on('exit', (code) => (exited = code ?? 'signal'));
  fs.mkdirSync(RUN_DIR, { recursive: true });
  fs.writeFileSync(CADDY_PID_FILE, JSON.stringify({ pid: child.pid, sites, upstream: cfg.port, fingerprint, config, startedAt: new Date().toISOString() }, null, 2));
  child.unref();

  let res = null;
  for (let i = 0; i < 40 && exited === null; i++) {
    await sleep(250);
    res = await httpsHealth('127.0.0.1', cfg.httpsPort, caPem, 1500);
    if (res.ok) break;
  }
  if (!res?.ok) {
    if (exited === null && isAlive(child.pid)) child.kill();
    fs.rmSync(CADDY_PID_FILE, { force: true });
    return {
      error: exited !== null ? `Caddy exited during startup (code ${exited}).` : `Caddy did not answer over HTTPS (${res?.error ?? 'no answer'}).`,
      hint: `Last lines of ${path.relative(ROOT, CADDY_LOG)}:\n${tail(CADDY_LOG)}`,
    };
  }
  ok(`OK (PID ${child.pid})`);
  return { pid: child.pid, sites };
}

/** Real HTTPS requests with full certificate checks, the way a phone or browser would make them. */
async function verifyHttps(cfg, names, caPem) {
  const problems = [];
  for (const host of ['localhost', ...names.lan]) {
    step(`HTTPS check ${httpsUrl(host, cfg.httpsPort)}`);
    const r = await httpsHealth(host, cfg.httpsPort, caPem);
    if (r.ok && !(host !== 'localhost' && r.hasPid)) ok();
    else {
      const why = r.ok ? 'the server revealed internal details to a network address' : r.error;
      console.log(red(`FAILED (${why})`));
      problems.push(`${httpsUrl(host, cfg.httpsPort)}: ${why}`);
    }
  }
  return problems;
}

/** Everything needed before Caddy can start. Exits with a clear error when something is missing. */
function prepareHttps(cfg) {
  step('HTTPS tools');
  const tools = httpsTools(cfg.env);
  const missing = [!tools.mkcert && 'mkcert', !tools.caddy && 'Caddy'].filter(Boolean);
  if (missing.length) fail(`${missing.join(' and ')} not found.`, INSTALL_HINT);
  const versions = { mkcert: toolVersion(tools.mkcert, ['-version']), caddy: toolVersion(tools.caddy, ['version']) };
  if (!versions.mkcert || !versions.caddy) fail(`${!versions.mkcert ? 'mkcert' : 'Caddy'} is installed but does not run.`, INSTALL_HINT);
  ok(`mkcert ${versions.mkcert}, Caddy ${versions.caddy}`);

  step('Network address');
  const names = httpsNames();
  if (!names.primary) {
    console.log(yellow('NONE'));
    warn('No local network address found (is Wi-Fi/Ethernet connected?). Only https://localhost will work until it is.');
  } else ok(names.primary);
  const cert = ensureCertificate(tools, names);
  return { tools, versions, names, ...cert };
}

// ---------------------------------------------------------------- setup

function runNpm(label, args, cwd) {
  const [cmd, full] = npmCommand(args);
  run(label, cmd, full, cwd);
}

function run(label, cmd, args, cwd) {
  step(label);
  log(SETUP_LOG, `$ ${cmd} ${args.join(' ')}   (in ${path.relative(ROOT, cwd) || '.'})`);
  const fd = fs.openSync(SETUP_LOG, 'a');
  const r = spawnSync(cmd, args, { cwd, stdio: ['ignore', fd, fd], windowsHide: true, env: withoutNodeEnv() });
  fs.closeSync(fd);
  if (r.status !== 0) fail(`${label} failed (exit code ${r.status ?? r.error?.message}).`, `Details:\n${tail(SETUP_LOG)}\n  Full log: ${path.relative(ROOT, SETUP_LOG)}`);
  ok();
}

/** NODE_ENV=production in the user's environment would make npm skip the build tools. */
function withoutNodeEnv() {
  const env = { ...process.env };
  delete env.NODE_ENV;
  return env;
}

function newestMtime(target) {
  if (!fs.existsSync(target)) return 0;
  const st = fs.statSync(target);
  if (!st.isDirectory()) return st.mtimeMs;
  let max = 0;
  for (const e of fs.readdirSync(target, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    max = Math.max(max, newestMtime(path.join(target, e.name)));
  }
  return max;
}

function ensureEnvFile() {
  step('Configuration (server/.env)');
  if (!fs.existsSync(ENV_FILE)) {
    const secret = crypto.randomBytes(48).toString('base64url');
    const text = fs
      .readFileSync(ENV_EXAMPLE, 'utf8')
      .replace(/^JWT_SECRET=.*$/m, `JWT_SECRET=${secret}`);
    fs.writeFileSync(ENV_FILE, text, { mode: 0o600 });
    ok('CREATED (with a new random secret)');
    return;
  }
  const env = parseEnv(ENV_FILE);
  if (!env.JWT_SECRET || env.JWT_SECRET.length < 32 || env.JWT_SECRET.startsWith('change-me')) {
    // The placeholder cannot sign sessions in production; replacing it only signs everyone out.
    const secret = crypto.randomBytes(48).toString('base64url');
    const text = fs.readFileSync(ENV_FILE, 'utf8');
    fs.writeFileSync(ENV_FILE, /^JWT_SECRET=.*$/m.test(text) ? text.replace(/^JWT_SECRET=.*$/m, `JWT_SECRET=${secret}`) : `${text.trimEnd()}\nJWT_SECRET=${secret}\n`);
    ok('UPDATED (generated a strong JWT_SECRET)');
    return;
  }
  ok();
}

function setup() {
  const nodeModules = path.join(ROOT, 'node_modules');
  const lock = path.join(ROOT, 'package-lock.json');
  const installed = path.join(nodeModules, '.package-lock.json');
  if (!fs.existsSync(installed) || newestMtime(lock) > newestMtime(installed)) {
    runNpm('Installing dependencies (first run needs internet)', ['install', '--no-audit', '--no-fund'], ROOT);
  } else {
    step('Dependencies');
    ok('INSTALLED');
  }
  if (!fs.existsSync(path.join(nodeModules, '.prisma', 'client', 'index.js'))) {
    run('Generating database client', process.execPath, [path.join(nodeModules, 'prisma', 'build', 'index.js'), 'generate'], SERVER);
  }

  const built = Math.min(newestMtime(ENTRY), newestMtime(path.join(CLIENT, 'dist', 'index.html')));
  const sources = Math.max(
    newestMtime(path.join(SERVER, 'src')),
    newestMtime(path.join(SERVER, 'prisma', 'schema.prisma')),
    newestMtime(path.join(CLIENT, 'src')),
    newestMtime(path.join(CLIENT, 'public')),
    newestMtime(path.join(CLIENT, 'index.html')),
  );
  if (!built || sources > built) runNpm('Building the app', ['run', 'build'], ROOT);
  else {
    step('App build');
    ok('UP TO DATE');
  }
}

/**
 * Non-destructive: applies pending migrations and creates the first admin only if none exists.
 * When an existing database has migrations still to apply, a copy is saved in backups/ first.
 */
function prepareDatabase(databaseUrl) {
  const env = { ...process.env, DATABASE_URL: databaseUrl };
  const dbFile = databaseFile(databaseUrl);
  if (dbFile && fs.existsSync(dbFile)) {
    // `migrate status` exits non-zero when migrations are pending (or it cannot tell): back up in both cases.
    const prisma = path.join(ROOT, 'node_modules', 'prisma', 'build', 'index.js');
    const st = spawnSync(process.execPath, [prisma, 'migrate', 'status'], { cwd: SERVER, env, encoding: 'utf8', windowsHide: true });
    if (st.status !== 0) {
      step('Database backup before migrations');
      try {
        ok(`OK (${path.relative(ROOT, backupDatabase(dbFile, 'before-migrate'))})`);
      } catch (e) {
        fail(`Could not back up the database, so no migration was applied (${e.message}).`, 'Free some disk space or check the backups/ folder, then run start again.');
      }
    }
  }
  for (const [label, args] of [
    ['Database migrations', [path.join(ROOT, 'node_modules', 'prisma', 'build', 'index.js'), 'migrate', 'deploy']],
    ['Initial admin account', [path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), '--env-file=.env', 'prisma/seed.ts']],
  ]) {
    step(label);
    log(SETUP_LOG, `$ node ${args.join(' ')}`);
    const fd = fs.openSync(SETUP_LOG, 'a');
    const r = spawnSync(process.execPath, args, { cwd: SERVER, stdio: ['ignore', fd, fd], env, windowsHide: true });
    fs.closeSync(fd);
    if (r.status !== 0) fail(`${label} failed.`, `Details:\n${tail(SETUP_LOG)}\n  Full log: ${path.relative(ROOT, SETUP_LOG)}`);
    ok();
  }
}

function rotate(file, maxBytes = 5 * 1024 * 1024) {
  try {
    if (fs.statSync(file).size > maxBytes) fs.renameSync(file, `${file}.1`);
  } catch {
    /* nothing to rotate */
  }
}

// ---------------------------------------------------------------- commands

function printAccess(cfg, h, https = null) {
  const ips = lanAddresses();
  const port = cfg.port;
  console.log(`Status: ${green('RUNNING')}`);
  console.log();
  if (cfg.caddy) {
    const lan = https?.names.lan ?? ips.filter((i) => !i.virtual).map((i) => i.address);
    console.log('Open on this computer:');
    console.log(`  ${bold(httpsUrl('localhost', cfg.httpsPort))}`);
    console.log();
    console.log('Open on phones, tablets and other PCs on the same Wi-Fi/router (HTTPS):');
    if (!lan.length) console.log(`  ${yellow('No local network address found. Is this computer connected to the router?')}`);
    for (const ip of lan) {
      const name = ips.find((i) => i.address === ip)?.name;
      console.log(`  ${bold(httpsUrl(ip, cfg.httpsPort))}${name ? dim(`   (${name})`) : ''}`);
    }
    console.log(dim(`  Each device trusts the local certificate authority once: ${path.relative(ROOT, PHONE_CA)} (docs/en/https.md).`));
    console.log();
    console.log('Backend API:');
    console.log(`  ${lan[0] ? httpsUrl(lan[0], cfg.httpsPort) : httpsUrl('localhost', cfg.httpsPort)}/api   ${dim('(same address as the website)')}`);
    console.log();
    console.log('HTTPS proxy:');
    const caddy = https?.caddyPid ?? findCaddy(cfg.httpsPort)?.pid;
    const cert = certInfo();
    console.log(
      `  Caddy ${caddy ? green('RUNNING') : red('NOT RUNNING')}${caddy ? dim(` (PID ${caddy})`) : ''}` +
        (cert ? dim(`   certificate valid until ${cert.validTo.toISOString().slice(0, 10)}`) : ''),
    );
    console.log(dim(`  App's internal port: http://127.0.0.1:${port} (this computer only)`));
    console.log();
  } else {
    console.log('Local Access (this computer):');
    console.log(`  http://localhost:${port}`);
    console.log();
    console.log('Network Access (phones, tablets, other PCs on the same Wi-Fi/router):');
    if (!ips.length) console.log(`  ${yellow('No local network address found. Is this computer connected to the router?')}`);
    for (const ip of ips) console.log(`  ${bold(`http://${ip.address}:${port}`)}${ip.virtual ? dim(`   (${ip.name} - virtual adapter, probably not reachable)`) : dim(`   (${ip.name})`)}`);
    console.log(dim('  Plain HTTP: phones cannot install the app or use it offline (HTTPS_MODE=off).'));
    console.log();
    console.log('Backend API:');
    console.log(`  ${ips[0] ? `http://${ips[0].address}:${port}/api` : `http://localhost:${port}/api`}   ${dim('(same port as the website)')}`);
    console.log();
  }
  console.log('Database:');
  console.log(`  ${h?.db === 'ok' ? green('RUNNING') : red('UNAVAILABLE')}   ${dim('(SQLite, embedded in the server process)')}`);
  console.log();
  console.log('Redis:');
  console.log(`  ${dim('NOT USED')}`);
  console.log();
}

/** Asks our server process to shut down cleanly; force-stops only that verified PID if it does not. */
async function stopServer({ pid, port }) {
  fs.mkdirSync(RUN_DIR, { recursive: true });
  fs.writeFileSync(STOP_FILE, String(pid)); // asks the server to close connections and the database cleanly
  for (let i = 0; i < 30 && isAlive(pid); i++) await sleep(250);
  let forced = false;
  if (isAlive(pid)) {
    // Still running after 7.5s. Re-check identity right before force-stopping this one PID.
    const h = await health(port);
    if ((h && h.pid === pid) || looksLikeOurServer(commandLine(pid))) {
      try {
        process.kill(pid);
        forced = true;
      } catch {
        /* exited meanwhile */
      }
      for (let i = 0; i < 20 && isAlive(pid); i++) await sleep(250);
    }
  }
  fs.rmSync(STOP_FILE, { force: true });
  if (isAlive(pid)) return { stopped: false };
  fs.rmSync(PID_FILE, { force: true });
  return { stopped: true, forced };
}

/** Starts or refreshes HTTPS for a running app. On failure prints why and returns null. */
async function bringUpHttps(cfg, prep) {
  const caddy = await ensureCaddy(cfg, prep.tools, prep.names, prep.caPem, prep.changed);
  if (caddy.error) {
    console.log(red('FAILED'));
    console.log();
    console.log(`  ${red('ERROR:')} ${caddy.error}`);
    if (caddy.hint) console.log(`  ${caddy.hint}`);
    return null;
  }
  const problems = await verifyHttps(cfg, prep.names, prep.caPem);
  return { caddyPid: caddy.pid, names: prep.names, problems };
}

function finish(cfg, h, httpsState, pid, extraWarnings = []) {
  const tools = cfg.caddy ? httpsTools(cfg.env) : {};
  const warnings = [...extraWarnings, ...firewallWarnings(cfg, tools.caddy)];
  if (httpsState?.problems.length) {
    warnings.unshift(`HTTPS answered locally but not on every address:\n    ${httpsState.problems.join('\n    ')}\n    See "Troubleshooting" in docs/en/https.md.`);
  }
  console.log();
  printAccess(cfg, h, httpsState);
  for (const w of warnings) warn(w);
  if (warnings.length) console.log();
  console.log(dim(`Logs: ${path.relative(ROOT, LOG_DIR)}${path.sep}   Server PID ${pid}${httpsState ? `, Caddy PID ${httpsState.caddyPid}` : ''}`));
  console.log(dim('Everything keeps running after this window is closed. Use stop to shut it down.'));
  console.log(LINE);
}

async function start() {
  banner();
  const [major, minor] = process.versions.node.split('.').map(Number);
  step(`Node.js ${process.versions.node}`);
  if (!nodeSupported(major, minor)) fail('Node.js 20.19+ or 22.12+ is required.', 'Download the LTS version from https://nodejs.org and run start again.');
  ok();
  step('npm');
  const [npmCmd, npmArgs] = npmCommand(['--version']);
  const npm = spawnSync(npmCmd, npmArgs, { encoding: 'utf8', windowsHide: true });
  if (npm.status !== 0) fail('npm was not found.', 'It is installed together with Node.js; reinstall Node.js from https://nodejs.org.');
  ok(npm.stdout.trim());

  ensureEnvFile();
  let cfg;
  try {
    cfg = settings();
  } catch (e) {
    fail(e.message, 'Fix it in server/.env.');
  }
  // Checked before anything starts, so a missing tool or a bad certificate never leaves a half-started app.
  const prep = cfg.caddy ? prepareHttps(cfg) : null;

  step('Already running?');
  const running = await findRunning();
  if (running) {
    ok('YES');
    const extra = [];
    if (running.host && running.host !== cfg.host) {
      extra.push(`The app is listening on ${running.host}, but the settings now say ${cfg.host}. Run stop, then start, to apply them.`);
    }
    // Still make sure HTTPS is up and matches the current address (it may have changed since the start).
    let httpsState = null;
    if (cfg.caddy) {
      httpsState = await bringUpHttps({ ...cfg, port: running.port }, prep);
      if (!httpsState) {
        console.log();
        console.log(`Status: ${yellow('RUNNING WITHOUT HTTPS')} ${dim(`(only http://127.0.0.1:${running.port} on this computer)`)}`);
        console.log(LINE);
        process.exit(1);
      }
    }
    finish({ ...cfg, port: running.port }, running.health, httpsState, running.pid, extra);
    return;
  }
  ok('NO');

  step(`Port ${cfg.port}${cfg.caddy ? ' (internal)' : ''}`);
  if (!(await portFree(cfg.port, cfg.host))) {
    const owner = portOwner(cfg.port);
    fail(
      `Port ${cfg.port} is already used by ${owner ?? 'another program'}.`,
      `That program was NOT stopped. Close it, or choose another port: set LAN_PORT=<number> in server/.env${cfg.caddy ? '' : ' (and run firewall-allow.bat again)'}.`,
    );
  }
  ok('FREE');
  if (cfg.caddy && !findCaddy(cfg.httpsPort)) {
    step(`Port ${cfg.httpsPort} (HTTPS)`);
    if (!(await portFree(cfg.httpsPort, '0.0.0.0'))) {
      const owner = portOwner(cfg.httpsPort);
      fail(
        `Port ${cfg.httpsPort} is already used by ${owner ?? 'another program'}.`,
        'That program was NOT stopped. Close it, or use another port: set HTTPS_PORT=<number> in server/.env (and run firewall-allow.bat again).',
      );
    }
    ok('FREE');
  }

  setup();
  prepareDatabase(cfg.databaseUrl);

  step('Starting server');
  fs.mkdirSync(RUN_DIR, { recursive: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.rmSync(STOP_FILE, { force: true });
  rotate(SERVER_LOG);
  const out = fs.openSync(SERVER_LOG, 'a');
  const child = spawn(process.execPath, ['--env-file=.env', ENTRY], {
    cwd: SERVER,
    detached: true, // keeps running after this window is closed
    windowsHide: true,
    stdio: ['ignore', out, out],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(cfg.port),
      HOST: cfg.host,
      DATABASE_URL: cfg.databaseUrl,
      RUN_DIR,
      // Behind Caddy: Secure cookies, and trust X-Forwarded-* from this computer only.
      ...(cfg.caddy ? { COOKIE_SECURE: 'true', TRUST_PROXY: 'loopback' } : {}),
    },
  });
  fs.closeSync(out);
  let exited = null;
  child.on('exit', (code) => (exited = code ?? 'signal'));
  fs.writeFileSync(PID_FILE, JSON.stringify({ pid: child.pid, port: cfg.port, host: cfg.host, startedAt: new Date().toISOString() }, null, 2));
  child.unref();

  let h = null;
  for (let i = 0; i < 60 && exited === null; i++) {
    await sleep(500);
    h = await health(cfg.port, 1000);
    if (h?.pid === child.pid) break;
    h = null;
  }
  if (!h || h.db !== 'ok') {
    if (exited === null && isAlive(child.pid)) child.kill();
    fs.rmSync(PID_FILE, { force: true });
    fail(
      exited !== null ? `The server exited during startup (code ${exited}).` : h ? 'The server started but cannot open the database.' : 'The server did not respond within 30 seconds.',
      `Last lines of ${path.relative(ROOT, SERVER_LOG)}:\n${tail(SERVER_LOG)}`,
    );
  }
  ok();

  let httpsState = null;
  if (cfg.caddy) {
    httpsState = await bringUpHttps(cfg, prep);
    if (!httpsState) {
      // Without HTTPS nobody else can reach the app: stop what this run started, so the state is clear.
      process.stdout.write('  Stopping the server again ... ');
      const r = await stopServer({ pid: child.pid, port: cfg.port });
      console.log(r.stopped ? green('OK') : red(`FAILED (PID ${child.pid} still running)`));
      console.log();
      console.log(`Status: ${red('NOT RUNNING')}`);
      console.log(LINE);
      process.exit(1);
    }
  }
  finish(cfg, h, httpsState, child.pid);
}

async function stop() {
  banner();
  const cfg = safeSettings();
  const httpsPort = cfg?.httpsPort ?? 443;
  let failed = false;

  // Caddy first, so nobody reaches a half-stopped app. Runs even if the app itself is already gone.
  const caddy = findCaddy(httpsPort);
  let caddyState = dim('NOT RUNNING');
  if (caddy) {
    process.stdout.write(`Stopping HTTPS proxy (Caddy, PID ${caddy.pid}) ... `);
    if (await stopCaddy(caddy)) {
      console.log(green('OK'));
      caddyState = green('STOPPED');
    } else {
      console.log(red('FAILED'));
      caddyState = red(`STILL RUNNING (PID ${caddy.pid})`);
      failed = true;
    }
  }

  const running = await findRunning();
  let serverStopped = true;
  let port = cfg?.port ?? 3000;
  if (running) {
    port = running.port;
    process.stdout.write(`Stopping server (PID ${running.pid}) ... `);
    const r = await stopServer(running);
    serverStopped = r.stopped;
    if (r.stopped) console.log(green(r.forced ? 'OK (forced)' : 'OK'));
    else {
      console.log(red('FAILED'));
      console.log(`  Process ${running.pid} did not stop. Nothing else was touched. See ${path.relative(ROOT, SERVER_LOG)}.`);
      failed = true;
    }
  }

  const released = async (p, host) => {
    for (let i = 0; i < 20; i++) {
      if (await portFree(p, host)) return true;
      await sleep(250);
    }
    return false;
  };
  console.log();
  if (!running && !caddy) {
    console.log('The application was not running. Nothing to stop.');
    console.log();
  }
  console.log(`HTTPS proxy: ${caddyState}`);
  console.log(`Frontend:    ${serverStopped ? green('STOPPED') : red('RUNNING')}`);
  console.log(`Backend:     ${serverStopped ? green('STOPPED') : red('RUNNING')}`);
  console.log(`Database:    ${serverStopped ? green('STOPPED') : red('RUNNING')}   ${dim('(SQLite file closed, all data kept)')}`);
  console.log(`Redis:       ${dim('NOT USED')}`);
  if (running) console.log(`Port ${port}:   ${(await released(port, '0.0.0.0')) ? green('RELEASED') : yellow('still in use by another program')}`);
  if (caddy) console.log(`Port ${httpsPort}:    ${(await released(httpsPort, '0.0.0.0')) ? green('RELEASED') : yellow('still in use by another program')}`);
  console.log(dim('Certificates, the database and all settings are kept.'));
  console.log();
  if (failed) {
    console.log(red('Not everything stopped (see above).'));
    console.log(LINE);
    process.exit(1);
  }
  if (running || caddy) console.log('Application successfully stopped.');
  console.log(LINE);
}

async function status() {
  banner();
  const cfg = safeSettings();
  const running = await findRunning();
  const caddy = cfg?.caddy ? findCaddy(cfg.httpsPort) : null;
  if (!running) {
    console.log(`Status: ${yellow('STOPPED')}`);
    if (caddy) console.log(`  ${yellow('Caddy is still running')} (PID ${caddy.pid}); stop shuts it down.`);
    console.log(LINE);
    process.exitCode = 3;
    return;
  }
  printAccess({ ...(cfg ?? { caddy: false, httpsPort: 443 }), port: running.port }, running.health, caddy ? { caddyPid: caddy.pid, names: httpsNames(), problems: [] } : null);
  console.log(dim(`Server PID ${running.pid}${running.orphan ? ' (started without the launcher)' : ''}`));
  console.log(LINE);
}

/** Copies the database to backups/. Refuses while the server runs: a copy taken mid-write could be incomplete. */
async function backup() {
  banner();
  let cfg;
  try {
    cfg = settings();
  } catch (e) {
    fail(e.message, 'Fix it in server/.env.');
  }
  const dbFile = databaseFile(cfg.databaseUrl);
  step('Database file');
  if (!dbFile) fail(`DATABASE_URL is not a SQLite file ("${cfg.databaseUrl}").`, 'Back up that database with its own tools.', 'NO BACKUP MADE');
  if (!fs.existsSync(dbFile)) fail(`${path.relative(ROOT, dbFile)} does not exist yet.`, 'It is created by the first start.', 'NO BACKUP MADE');
  ok(path.relative(ROOT, dbFile));
  step('Server stopped?');
  const running = await findRunning();
  if (running) fail(`The server is running (PID ${running.pid}).`, 'Run stop first, then backup, then start again.', 'NO BACKUP MADE');
  ok('YES');
  step('Copying');
  let dest;
  try {
    dest = backupDatabase(dbFile, 'manual');
  } catch (e) {
    fail(`The copy failed (${e.message}).`, undefined, 'NO BACKUP MADE');
  }
  ok();
  console.log();
  console.log(`Backup saved: ${bold(path.relative(ROOT, dest))} ${dim(`(${(fs.statSync(dest).size / 1024).toFixed(0)} KB)`)}`);
  console.log(dim('Copy it somewhere outside this computer too (USB drive, another PC). Old backups are never deleted automatically.'));
  console.log(LINE);
}

const command = process.argv[2];
const commands = {
  start,
  stop,
  status,
  backup,
  // The ports the firewall must allow (firewall-allow.bat), comma-separated.
  port: async () => {
    console.log(publicPorts(settings()).join(','));
  },
};
if (!commands[command]) {
  console.error('Usage: node scripts/lan.mjs <start|stop|status|backup|port>');
  process.exit(2);
}
commands[command]().catch((e) => {
  console.error(red(`Unexpected error: ${e?.stack ?? e}`));
  process.exit(1);
});
