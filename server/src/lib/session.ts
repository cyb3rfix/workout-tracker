import type { CookieOptions, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';

interface SessionPayload {
  sub: string;
  ver: number;
}

const cookieOptions = (): CookieOptions => ({
  httpOnly: true,
  secure: config.secureCookies,
  sameSite: 'strict',
  path: '/',
});

export function issueSession(res: Response, user: { id: string; tokenVersion: number }) {
  const token = jwt.sign({ sub: user.id, ver: user.tokenVersion } satisfies SessionPayload, config.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: `${config.sessionTtlHours}h`,
  });
  res.cookie(config.cookieName, token, { ...cookieOptions(), maxAge: config.sessionTtlHours * 3_600_000 });
}

export function clearSession(res: Response) {
  res.clearCookie(config.cookieName, cookieOptions());
}

export function readSession(token: string | undefined): SessionPayload | null {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    if (typeof payload === 'object' && typeof payload.sub === 'string' && typeof payload.ver === 'number') {
      return { sub: payload.sub, ver: payload.ver };
    }
    return null;
  } catch {
    return null;
  }
}
