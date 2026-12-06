import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, parse } from '../lib/http.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { bootstrap, logsPage, pull, push } from '../services/sync.js';

/**
 * Offline sync for regular users (admins work online only). Like every user route, the owner comes from
 * the session; operations carry no user id, and a strict schema rejects one.
 */
export const syncRouter = Router();
syncRouter.use(requireAuth, requireRole('USER'));

syncRouter.get(
  '/bootstrap',
  asyncHandler(async (req, res) => {
    res.json(await bootstrap(req.user!));
  }),
);

const logsQuery = z
  .object({ after: z.string().min(1).max(64).optional(), limit: z.coerce.number().int().min(1).max(1000).default(500) })
  .strict();

syncRouter.get(
  '/logs',
  asyncHandler(async (req, res) => {
    const { after, limit } = parse(logsQuery, req.query);
    res.json(await logsPage(req.user!, after, limit));
  }),
);

const pullQuery = z
  .object({ cursor: z.coerce.number().int().min(0), limit: z.coerce.number().int().min(1).max(500).default(200) })
  .strict();

syncRouter.get(
  '/pull',
  asyncHandler(async (req, res) => {
    const { cursor, limit } = parse(pullQuery, req.query);
    res.json(await pull(req.user!, cursor, limit));
  }),
);

export const PUSH_MAX_OPERATIONS = 50;
const pushBody = z.object({ operations: z.array(z.unknown()).min(1).max(PUSH_MAX_OPERATIONS) }).strict();

syncRouter.post(
  '/push',
  asyncHandler(async (req, res) => {
    const { operations } = parse(pushBody, req.body);
    res.json(await push(req.user!, operations));
  }),
);
