import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db.js';
import { badRequest, conflict, HttpError } from '../lib/errors.js';
import { asyncHandler, parse } from '../lib/http.js';
import { dummyVerify, hashPassword, verifyPassword } from '../lib/password.js';
import { clearSession, issueSession } from '../lib/session.js';
import { usernameKey } from '../lib/username.js';
import { emailSchema, PASSWORD_MAX, passwordSchema, timezoneSchema, usernameSchema } from '../lib/validation.js';
import { requireAuth } from '../middleware/auth.js';
import { loginLimiter, registerLimiter } from '../middleware/rateLimit.js';
import { publicUser } from './serializers.js';

export const authRouter = Router();

const registerSchema = z
  .object({
    username: usernameSchema,
    email: emailSchema,
    password: passwordSchema,
    confirmPassword: z.string(),
    timezone: timezoneSchema.optional(),
  })
  .strict()
  .refine((d) => d.password === d.confirmPassword, { message: 'Passwords do not match', path: ['confirmPassword'] });

authRouter.post(
  '/register',
  registerLimiter,
  asyncHandler(async (req, res) => {
    const data = parse(registerSchema, req.body);
    const key = usernameKey(data.username);
    const taken = await prisma.user.findFirst({
      where: { OR: [{ usernameKey: key }, { email: data.email }] },
      select: { usernameKey: true },
    });
    if (taken?.usernameKey === key) throw conflict('USERNAME_TAKEN', 'This username is already taken');
    if (taken) throw conflict('EMAIL_TAKEN', 'An account with this email already exists');

    // Role is never taken from the request: public registration always creates a USER.
    const user = await prisma.user.create({
      data: {
        username: data.username,
        usernameKey: key,
        email: data.email,
        passwordHash: await hashPassword(data.password),
        role: 'USER',
        timezone: data.timezone ?? 'UTC',
      },
    });
    issueSession(res, user);
    res.status(201).json({ user: publicUser(user) });
  }),
);

const loginSchema = z
  .object({
    // Accepts username or email, compared the same way as at registration.
    username: z.string().trim().min(1, 'Username is required').max(1024),
    password: z.string().min(1, 'Password is required').max(PASSWORD_MAX),
    portal: z.enum(['user', 'admin']).default('user'),
  })
  .strict();

authRouter.post(
  '/login',
  loginLimiter,
  asyncHandler(async (req, res) => {
    const data = parse(loginSchema, req.body);
    const user = await prisma.user.findFirst({
      where: { OR: [{ usernameKey: usernameKey(data.username) }, { email: data.username.toLowerCase() }] },
    });
    const valid = user ? await verifyPassword(user.passwordHash, data.password) : await dummyVerify(data.password);
    if (!user || !valid) throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');

    const expectedRole = data.portal === 'admin' ? 'ADMIN' : 'USER';
    if (user.role !== expectedRole) {
      throw new HttpError(
        403,
        'WRONG_PORTAL',
        user.role === 'ADMIN'
          ? 'Administrators must sign in through the admin login page'
          : 'Please sign in through the user login page',
      );
    }
    issueSession(res, user);
    res.json({ user: publicUser(user) });
  }),
);

authRouter.post('/logout', (_req, res) => {
  clearSession(res);
  res.status(204).end();
});

authRouter.get('/me', (req, res) => {
  // `reason` lets an offline-capable client tell an expired session from a deleted account.
  res.json(req.user ? { user: publicUser(req.user) } : { user: null, reason: req.authFailure ?? null });
});

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required').max(PASSWORD_MAX),
    newPassword: passwordSchema,
    confirmPassword: z.string(),
  })
  .strict()
  .refine((d) => d.newPassword === d.confirmPassword, { message: 'Passwords do not match', path: ['confirmPassword'] })
  .refine((d) => d.newPassword !== d.currentPassword, {
    message: 'New password must be different from the current password',
    path: ['newPassword'],
  });

authRouter.post(
  '/change-password',
  requireAuth,
  asyncHandler(async (req, res) => {
    const data = parse(changePasswordSchema, req.body);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id } });
    if (!(await verifyPassword(user.passwordHash, data.currentPassword))) {
      throw badRequest('INVALID_PASSWORD', 'Current password is incorrect');
    }
    // Bumping tokenVersion revokes every other session; this one gets a fresh token.
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await hashPassword(data.newPassword),
        tokenVersion: { increment: 1 },
      },
    });
    issueSession(res, updated);
    res.json({ user: publicUser(updated) });
  }),
);
