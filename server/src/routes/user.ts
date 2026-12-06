import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db.js';
import { asyncHandler, parse } from '../lib/http.js';
import { daySchema, idSchema, noteSchema, paginationSchema, repsSchema, sessionPayloadSchema } from '../lib/validation.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { recordChange } from '../services/changes.js';
import { createLog, deleteLog, exercisesOn, getDashboard, listLogs, loggableDays, updateLog } from '../services/logs.js';
import { createSession, deleteSession, listSessions } from '../services/sessions.js';
import { getExerciseStats, getHistory, getSummary, getTimedStats, getTimeline } from '../services/stats.js';

/** Endpoints for regular users. Every query is scoped to req.user.id, never to a client-supplied user id. */
export const userRouter = Router();
userRouter.use(requireAuth, requireRole('USER'));


userRouter.get(
  '/dashboard',
  asyncHandler(async (req, res) => {
    res.json(await getDashboard(req.user!));
  }),
);

// `date` is the workout day (YYYY-MM-DD in the user's timezone), today when omitted. The server checks it
// against the account's range and the exercise's availability; the owner always comes from the session.
const createLogSchema = z
  .object({
    exerciseId: idSchema,
    reps: repsSchema,
    note: noteSchema,
    clientRequestId: z.string().uuid().optional(),
    date: daySchema.optional(),
  })
  .strict();

userRouter.post(
  '/logs',
  asyncHandler(async (req, res) => {
    const data = parse(createLogSchema, req.body);
    const { log, created } = await createLog(req.user!, data);
    res.status(created ? 201 : 200).json({ log });
  }),
);

userRouter.get(
  '/logs',
  asyncHandler(async (req, res) => {
    const { page, pageSize } = parse(paginationSchema, req.query);
    res.json(await listLogs(req.user!, page, pageSize));
  }),
);

/** Exercises that can be logged on a given day, with the target in force then (for the "previous workout" form). */
userRouter.get(
  '/logs/exercises',
  asyncHandler(async (req, res) => {
    const { date } = parse(z.object({ date: daySchema }), req.query);
    const range = loggableDays(req.user!);
    const inRange = date >= range.from && date <= range.to;
    const exercises = inRange ? await exercisesOn(prisma, req.user!, date) : [];
    // Only exercises counted in repetitions that day: timed sessions are recorded with the timer, not this form.
    const repExercises = exercises.filter((e) => e.goalTypes.includes('REPS'));
    res.json({ date, ...range, exercises: repExercises.map(({ id, name, icon, target }) => ({ id, name, icon, dailyTarget: target })) });
  }),
);

const updateLogSchema = z
  .object({ reps: repsSchema.optional(), note: noteSchema, date: daySchema.optional(), exerciseId: idSchema.optional() })
  .strict()
  .refine((d) => Object.values(d).some((v) => v !== undefined), 'Nothing to update');

userRouter.patch(
  '/logs/:id',
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    const data = parse(updateLogSchema, req.body);
    res.json({ log: await updateLog(req.user!, id, data) });
  }),
);

userRouter.delete(
  '/logs/:id',
  asyncHandler(async (req, res) => {
    await deleteLog(req.user!, parse(idSchema, req.params.id));
    res.status(204).end();
  }),
);

userRouter.get(
  '/stats/summary',
  asyncHandler(async (req, res) => {
    res.json(await getSummary(req.user!));
  }),
);

userRouter.get(
  '/stats/exercises',
  asyncHandler(async (req, res) => {
    res.json({ items: await getExerciseStats(req.user!) });
  }),
);

userRouter.get(
  '/stats/history',
  asyncHandler(async (req, res) => {
    const { page, pageSize } = parse(paginationSchema, req.query);
    res.json(await getHistory(req.user!, page, pageSize));
  }),
);

const rangeSchema = z.object({
  range: z.enum(['7d', '30d', '90d', '365d', 'all']).default('30d'),
});

userRouter.get(
  '/stats/timeline',
  asyncHandler(async (req, res) => {
    const { range } = parse(rangeSchema, req.query);
    res.json(await getTimeline(req.user!, range));
  }),
);

userRouter.get(
  '/stats/timed',
  asyncHandler(async (req, res) => {
    const { range } = parse(rangeSchema, req.query);
    res.json(await getTimedStats(req.user!, range));
  }),
);

// Timed sessions. The id is a UUID made on the device: sending the same session again returns the stored one.
const createSessionSchema = sessionPayloadSchema.extend({ id: z.string().uuid() }).strict();

userRouter.post(
  '/sessions',
  asyncHandler(async (req, res) => {
    const data = parse(createSessionSchema, req.body);
    const { session, created } = await createSession(req.user!, data);
    res.status(created ? 201 : 200).json({ session });
  }),
);

userRouter.get(
  '/sessions',
  asyncHandler(async (req, res) => {
    const { page, pageSize } = parse(paginationSchema, req.query);
    res.json(await listSessions(req.user!, page, pageSize));
  }),
);

userRouter.delete(
  '/sessions/:id',
  asyncHandler(async (req, res) => {
    await deleteSession(req.user!, parse(idSchema, req.params.id));
    res.status(204).end();
  }),
);

// The client must send this exact value, so a stray or replayed POST cannot wipe data by accident.
const resetStatsSchema = z.object({ confirm: z.literal('RESET_ALL_STATISTICS') }).strict();

/**
 * Deletes every rep log (today's and backdated ones alike), timed session and daily target snapshot of the signed-in user, in one transaction.
 * All statistics are computed from these rows, so they all return to zero. The account,
 * its credentials, profile and settings, and the published exercises are untouched.
 * The owner comes from the session only; the strict schema rejects a userId in the body.
 */
userRouter.post(
  '/stats/reset',
  asyncHandler(async (req, res) => {
    parse(resetStatsSchema, req.body);
    const userId = req.user!.id;
    const result = await prisma.$transaction(async (tx) => {
      const logs = await tx.repLog.deleteMany({ where: { userId } });
      const days = await tx.dailyExerciseTarget.deleteMany({ where: { userId } });
      const sessions = await tx.durationSession.deleteMany({ where: { userId } });
      // A new generation: offline operations queued before the reset can no longer bring old data back.
      const { dataGeneration } = await tx.user.update({ where: { id: userId }, data: { dataGeneration: { increment: 1 } } });
      await recordChange(tx, userId, 'RESET', userId);
      return { deletedLogs: logs.count, deletedDays: days.count, deletedSessions: sessions.count, generation: dataGeneration };
    });
    res.json(result);
  }),
);
