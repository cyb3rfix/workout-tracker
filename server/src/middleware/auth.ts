import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { forbidden, unauthorized } from '../lib/errors.js';
import { asyncHandler } from '../lib/http.js';
import { readSession } from '../lib/session.js';

export type Role = 'ADMIN' | 'USER';

/**
 * SESSION_EXPIRED: the cookie is expired or invalid; SESSION_REVOKED: signed out everywhere or the password
 * changed; ACCOUNT_DELETED: the signed session is genuine but its account no longer exists. Only someone who
 * holds a valid session for that account learns the last one, so it reveals nothing about other accounts.
 */
export type AuthFailure = 'SESSION_EXPIRED' | 'SESSION_REVOKED' | 'ACCOUNT_DELETED';

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  role: Role;
  timezone: string;
  tokenVersion: number;
  createdAt: Date;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      /** Why a presented session was not accepted, so offline clients can react correctly. */
      authFailure?: AuthFailure;
    }
  }
}

/**
 * Loads the user from the session cookie on every request. The user (and role)
 * always come from the database, never from client-supplied data, and a bumped
 * tokenVersion revokes all previously issued sessions.
 */
export const authenticate = asyncHandler(async (req, _res, next) => {
  const token = req.cookies?.[config.cookieName];
  const session = readSession(token);
  if (token && !session) req.authFailure = 'SESSION_EXPIRED';
  if (session) {
    const user = await prisma.user.findUnique({
      where: { id: session.sub },
      select: {
        id: true,
        username: true,
        email: true,
        role: true,
        timezone: true,
        tokenVersion: true,
        createdAt: true,
      },
    });
    if (user && user.tokenVersion === session.ver) req.user = user as AuthUser;
    else req.authFailure = user ? 'SESSION_REVOKED' : 'ACCOUNT_DELETED';
  }
  next();
});

const authError = (req: Request) => unauthorized(undefined, req.authFailure);

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(authError(req));
  next();
}

export const requireRole =
  (...roles: Role[]) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(authError(req));
    if (!roles.includes(req.user.role)) return next(forbidden());
    next();
  };

/** Basic CSRF defence in addition to SameSite=strict cookies: reject cross-origin state changes. */
export function sameOriginGuard(req: Request, _res: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (origin) {
    const host = req.get('host');
    let sameHost = false;
    try {
      sameHost = new URL(origin).host === host;
    } catch {
      /* invalid origin header */
    }
    if (!sameHost && origin !== config.clientOrigin) return next(forbidden('Cross-origin request rejected'));
  }
  next();
}
