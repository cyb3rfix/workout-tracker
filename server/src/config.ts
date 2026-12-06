function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

function flag(name: string, fallback: boolean): boolean {
  const value = process.env[name]?.trim().toLowerCase();
  if (!value) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value);
}

/**
 * Which reverse proxy may set X-Forwarded-For / X-Forwarded-Proto. 0 = none (devices connect directly).
 * "loopback" = only a proxy on this machine (Caddy, started by the start script): a client elsewhere can
 * then never fake its IP. A number trusts that many hops whatever their address, so prefer "loopback".
 */
function trustProxy(value: string | undefined): number | 'loopback' {
  const v = value?.trim().toLowerCase() || '0';
  if (v === 'loopback') return v;
  if (/^\d+$/.test(v)) return Number(v);
  throw new Error(`TRUST_PROXY must be 0, a number of proxies, or "loopback" (got "${value}")`);
}

const nodeEnv = process.env.NODE_ENV ?? 'development';
const jwtSecret = required('JWT_SECRET');
if (nodeEnv === 'production' && (jwtSecret.length < 32 || jwtSecret.startsWith('change-me'))) {
  throw new Error('JWT_SECRET must be a long random value in production');
}

export const config = {
  nodeEnv,
  isProd: nodeEnv === 'production',
  isTest: nodeEnv === 'test',
  port: Number(process.env.PORT ?? 4000),
  /** 0.0.0.0 = every IPv4 interface, so other devices on the LAN can connect. */
  host: process.env.HOST ?? '0.0.0.0',
  /** Drop connections whose source address is not loopback or a private (RFC 1918 / link-local) address. */
  lanOnly: flag('LAN_ONLY', true),
  /**
   * Set only when the app is served over HTTPS (the start script does this when Caddy serves HTTPS in front
   * of the app; see docs/en/https.md). Plain-HTTP access needs this off, otherwise browsers would drop the
   * session cookie.
   */
  secureCookies: flag('COOKIE_SECURE', false),
  trustProxy: trustProxy(process.env.TRUST_PROXY),
  /** Set by the start/stop launcher: where it looks for stop requests. */
  runDir: process.env.RUN_DIR,
  jwtSecret,
  sessionTtlHours: Number(process.env.SESSION_TTL_HOURS ?? 12),
  clientOrigin: process.env.CLIENT_ORIGIN ?? 'http://localhost:5173',
  cookieName: 'wt_session',
};
