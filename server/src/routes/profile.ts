import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db.js';
import { badRequest, conflict } from '../lib/errors.js';
import { asyncHandler, parse } from '../lib/http.js';
import { verifyPassword } from '../lib/password.js';
import { usernameKey } from '../lib/username.js';
import { emailSchema, timezoneSchema, usernameSchema } from '../lib/validation.js';
import { requireAuth } from '../middleware/auth.js';
import { recordChange } from '../services/changes.js';
import { publicUser } from './serializers.js';

/** Profile settings, shared by USER and ADMIN accounts. */
export const profileRouter = Router();
profileRouter.use(requireAuth);

const updateProfileSchema = z
  .object({
    username: usernameSchema.optional(),
    email: emailSchema.optional(),
    timezone: timezoneSchema.optional(),
    // Required when changing a login identifier (username or email).
    currentPassword: z.string().max(128).optional(),
  })
  .strict();

profileRouter.patch(
  '/',
  asyncHandler(async (req, res) => {
    const data = parse(updateProfileSchema, req.body);
    const me = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id } });

    const usernameChanged = data.username !== undefined && data.username !== me.username;
    const emailChanged = data.email !== undefined && data.email !== me.email;
    if (usernameChanged || emailChanged) {
      const ok = data.currentPassword ? await verifyPassword(me.passwordHash, data.currentPassword) : false;
      if (!ok) throw badRequest('INVALID_PASSWORD', 'Enter your current password to change your username or email');
    }
    // Changing only the spelling of one's own name (e.g. "ali" -> "Ali") keeps the same key.
    const key = usernameChanged ? usernameKey(data.username!) : me.usernameKey;
    const owner = usernameChanged ? await prisma.user.findUnique({ where: { usernameKey: key }, select: { id: true } }) : null;
    if (owner && owner.id !== me.id) {
      throw conflict('USERNAME_TAKEN', 'This username is already taken');
    }
    if (emailChanged && (await prisma.user.findUnique({ where: { email: data.email } }))) {
      throw conflict('EMAIL_TAKEN', 'An account with this email already exists');
    }

    const updated = await prisma.$transaction(async (tx) => {
      const u = await tx.user.update({
        where: { id: me.id },
        data: {
          ...(usernameChanged ? { username: data.username, usernameKey: key } : {}),
          ...(emailChanged ? { email: data.email } : {}),
          ...(data.timezone ? { timezone: data.timezone } : {}),
        },
      });
      // Other devices of this user refresh the cached profile (the timezone decides what "today" is).
      await recordChange(tx, me.id, 'USER', me.id);
      return u;
    });
    res.json({ user: publicUser(updated) });
  }),
);
