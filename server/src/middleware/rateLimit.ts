import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { config } from '../config.js';
import { usernameKey } from '../lib/username.js';

const message = (msg: string) => ({ error: { code: 'RATE_LIMITED', message: msg } });

/** Brute-force protection: limits attempts per IP + username. */
export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: config.isTest ? 5 : 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => {
    const ip = ipKeyGenerator(req.ip ?? 'unknown');
    const name = typeof req.body?.username === 'string' ? usernameKey(req.body.username.slice(0, 1024)).slice(0, 64) : '';
    return `${ip}|${name}`;
  },
  message: message('Too many login attempts. Please try again in 15 minutes.'),
});

export const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: config.isTest ? 1000 : 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: message('Too many accounts created from this address. Please try again later.'),
});

export const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: config.isTest ? 10_000 : 300,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: message('Too many requests. Please slow down.'),
});
