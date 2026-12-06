import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../db.js';
import { addDays, dayInTimezone } from '../lib/dates.js';
import { conflict, HttpError, notFound } from '../lib/errors.js';
import { asyncHandler, parse } from '../lib/http.js';
import { hashPassword } from '../lib/password.js';
import { usernameKey } from '../lib/username.js';
import { CUSTOM_ICON_RE, daySchema, EXERCISE_STATUSES, GOAL_TYPES, iconKeySchema, idSchema, paginationSchema, passwordSchema, secondsSchema } from '../lib/validation.js';
import { iconsAdminRouter } from './icons.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { recordChange } from '../services/changes.js';

/** Admin-only API. RBAC is enforced here on the server, independent of what the UI shows. */
export const adminRouter = Router();
adminRouter.use(requireAuth, requireRole('ADMIN'));
adminRouter.use('/icons', iconsAdminRouter);

const exerciseSelect = {
  id: true,
  name: true,
  description: true,
  icon: true,
  goalType: true,
  dailyTarget: true,
  targetSeconds: true,
  status: true,
  availableFrom: true,
  publishedAt: true,
  updatedAt: true,
  deletedAt: true,
} satisfies Prisma.ExerciseSelect;

const exerciseFields = {
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(60, 'Name must be at most 60 characters'),
  description: z.string().trim().max(500, 'Description must be at most 500 characters').nullable().optional(),
  icon: iconKeySchema,
  goalType: z.enum(GOAL_TYPES),
  // Duration goal in whole seconds (DURATION). Stored in seconds only; the form offers hours/minutes/seconds.
  targetSeconds: secondsSchema,
  dailyTarget: z
    .number({ invalid_type_error: 'Daily target must be a number' })
    .int('Daily target must be a whole number')
    .positive('Daily target must be greater than zero')
    .max(10_000, 'Daily target must be at most 10,000'),
  // ARCHIVED is reached through archive/delete; admins pick Active or Inactive in the form.
  status: z.enum(EXERCISE_STATUSES),
  availableFrom: daySchema,
};

async function assertUniqueName(name: string, exceptId?: string) {
  // Case-insensitive uniqueness among exercises that are not deleted.
  const clash = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT "id" FROM "Exercise"
    WHERE lower("name") = lower(${name}) AND "deletedAt" IS NULL ${exceptId ? Prisma.sql`AND "id" <> ${exceptId}` : Prisma.empty}
    LIMIT 1`);
  if (clash.length) throw conflict('EXERCISE_EXISTS', 'An exercise with this name already exists');
}

/** A custom icon must exist when it is chosen (built-in keys are checked by the schema). */
async function assertIconExists(icon: string | undefined) {
  if (!icon || !CUSTOM_ICON_RE.test(icon)) return;
  const found = await prisma.customIcon.findUnique({ where: { id: icon.slice('custom:'.length) }, select: { id: true } });
  if (!found) throw new HttpError(400, 'VALIDATION_ERROR', 'Unknown icon', [{ path: 'icon', message: 'Unknown icon' }]);
}

type Goal = { goalType: string; dailyTarget: number; targetSeconds: number | null };

/** The complete goal after a create/edit must be usable: a duration goal needs its seconds. */
function assertGoal(goal: Goal) {
  if (goal.goalType === 'DURATION' && !goal.targetSeconds) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Enter the duration goal', [{ path: 'targetSeconds', message: 'Enter the duration goal' }]);
  }
}

async function withUsage<T extends { id: string }>(exercises: T[]) {
  const ids = exercises.map((e) => e.id);
  const [usage, timed] = await Promise.all([
    prisma.repLog.groupBy({ by: ['exerciseId'], where: { exerciseId: { in: ids } }, _sum: { reps: true }, _count: { _all: true } }),
    prisma.durationSession.groupBy({ by: ['exerciseId'], where: { exerciseId: { in: ids } }, _sum: { durationSeconds: true }, _count: { _all: true } }),
  ]);
  const map = new Map(usage.map((u) => [u.exerciseId, { totalReps: u._sum.reps ?? 0, logCount: u._count._all }]));
  const tmap = new Map(timed.map((u) => [u.exerciseId, { totalSeconds: u._sum.durationSeconds ?? 0, sessionCount: u._count._all }]));
  return exercises.map((e) => ({
    ...e,
    ...(map.get(e.id) ?? { totalReps: 0, logCount: 0 }),
    ...(tmap.get(e.id) ?? { totalSeconds: 0, sessionCount: 0 }),
  }));
}

adminRouter.get(
  '/overview',
  asyncHandler(async (req, res) => {
    const today = dayInTimezone(req.user!.timezone);
    const [users, statusCounts, todayAgg, activeToday, recentUsers] = await Promise.all([
      prisma.user.count({ where: { role: 'USER' } }),
      prisma.exercise.groupBy({ by: ['status'], where: { deletedAt: null }, _count: { _all: true } }),
      prisma.repLog.aggregate({ where: { date: today }, _sum: { reps: true }, _count: { _all: true } }),
      prisma.repLog.groupBy({ by: ['userId'], where: { date: today } }),
      prisma.user.findMany({
        where: { role: 'USER' },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { id: true, username: true, email: true, createdAt: true },
      }),
    ]);
    const byStatus = Object.fromEntries(statusCounts.map((s) => [s.status, s._count._all]));
    res.json({
      date: today,
      users,
      exercises: { active: byStatus.ACTIVE ?? 0, inactive: byStatus.INACTIVE ?? 0, archived: byStatus.ARCHIVED ?? 0 },
      today: { reps: todayAgg._sum.reps ?? 0, logs: todayAgg._count._all, activeUsers: activeToday.length },
      recentUsers,
    });
  }),
);

const listExercisesSchema = z.object({
  status: z.enum([...EXERCISE_STATUSES, 'ALL']).default('ALL'),
});

adminRouter.get(
  '/exercises',
  asyncHandler(async (req, res) => {
    const { status } = parse(listExercisesSchema, req.query);
    const exercises = await prisma.exercise.findMany({
      where: { deletedAt: null, ...(status !== 'ALL' ? { status } : {}) },
      orderBy: [{ status: 'asc' }, { publishedAt: 'asc' }],
      select: exerciseSelect,
    });
    res.json({ items: await withUsage(exercises) });
  }),
);

adminRouter.get(
  '/exercises/:id',
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    const exercise = await prisma.exercise.findFirst({
      where: { id, deletedAt: null },
      select: {
        ...exerciseSelect,
        targetHistory: { orderBy: { changedAt: 'desc' }, select: { goalType: true, dailyTarget: true, targetSeconds: true, changedAt: true } },
      },
    });
    if (!exercise) throw notFound('Exercise not found');
    const [withStats] = await withUsage([exercise]);
    res.json({ exercise: withStats });
  }),
);

const createExerciseSchema = z
  .object({
    ...exerciseFields,
    icon: exerciseFields.icon.default('dumbbell'),
    goalType: exerciseFields.goalType.default('REPS'),
    dailyTarget: exerciseFields.dailyTarget.optional(),
    targetSeconds: exerciseFields.targetSeconds.optional(),
    status: z.enum(['ACTIVE', 'INACTIVE']).default('ACTIVE'),
    availableFrom: daySchema.optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    if (d.goalType === 'REPS' && d.dailyTarget === undefined) ctx.addIssue({ code: 'custom', path: ['dailyTarget'], message: 'Daily target is required' });
  });

adminRouter.post(
  '/exercises',
  asyncHandler(async (req, res) => {
    const data = parse(createExerciseSchema, req.body);
    // A timed exercise created as such has no rep goal yet; the column requires one (> 0), so it holds 1
    // until an admin switches it to repetitions and enters a real one. It is never shown or used meanwhile.
    const goal: Goal = {
      goalType: data.goalType,
      dailyTarget: data.dailyTarget ?? 1,
      targetSeconds: data.goalType === 'DURATION' ? (data.targetSeconds ?? null) : null,
    };
    assertGoal(goal);
    await assertUniqueName(data.name);
    await assertIconExists(data.icon);
    const exercise = await prisma.$transaction(async (tx) => {
      const created = await tx.exercise.create({
        data: {
          name: data.name,
          description: data.description || null,
          icon: data.icon,
          ...goal,
          status: data.status,
          availableFrom: data.availableFrom ?? dayInTimezone(req.user!.timezone),
          createdById: req.user!.id,
        },
        select: exerciseSelect,
      });
      await tx.exerciseTargetHistory.create({ data: { exerciseId: created.id, ...goal } });
      await tx.exerciseStatusHistory.create({ data: { exerciseId: created.id, status: created.status } });
      // Offline clients pull catalogue changes from the change feed.
      await recordChange(tx, null, 'EXERCISE', created.id);
      return created;
    });
    res.status(201).json({ exercise });
  }),
);

const updateExerciseSchema = z
  .object(exerciseFields)
  .partial()
  .strict()
  .refine((d) => Object.keys(d).length > 0, 'Nothing to update');

adminRouter.patch(
  '/exercises/:id',
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    const data = parse(updateExerciseSchema, req.body);
    const current = await prisma.exercise.findFirst({ where: { id, deletedAt: null } });
    if (!current) throw notFound('Exercise not found');
    if (data.name !== undefined) await assertUniqueName(data.name, id);
    await assertIconExists(data.icon);
    // The goal after this edit. Switching type keeps the other kind's value, so switching back restores it.
    const goal: Goal = {
      goalType: data.goalType ?? current.goalType,
      dailyTarget: data.dailyTarget ?? current.dailyTarget,
      targetSeconds: data.targetSeconds ?? current.targetSeconds,
    };
    assertGoal(goal);
    const goalChanged =
      goal.goalType !== current.goalType ||
      (goal.goalType === 'REPS' ? goal.dailyTarget !== current.dailyTarget : goal.targetSeconds !== current.targetSeconds);

    // Past RepLogs and DailyExerciseTarget snapshots are untouched: a new target only
    // applies from today onwards. The change is recorded in the target history.
    const exercise = await prisma.$transaction(async (tx) => {
      const updated = await tx.exercise.update({
        where: { id },
        data: {
          ...data,
          ...(data.description !== undefined ? { description: data.description || null } : {}),
        },
        select: exerciseSelect,
      });
      // Users can log past days only for exercises that were active then, so every status change is kept.
      if (data.status !== undefined && data.status !== current.status) {
        await tx.exerciseStatusHistory.create({ data: { exerciseId: id, status: data.status } });
      }
      // Every goal change (type or value) is recorded with the whole goal, so past days keep theirs.
      if (goalChanged) await tx.exerciseTargetHistory.create({ data: { exerciseId: id, ...goal } });
      if (goal.goalType === 'REPS' && data.dailyTarget !== undefined && data.dailyTarget !== current.dailyTarget) {
        // The new target applies to *today* as well, where "today" depends on each user's timezone.
        // Every timezone's today lies within [UTC today - 1, UTC today + 1], so only a few rows are candidates.
        const candidates = await tx.dailyExerciseTarget.findMany({
          where: { exerciseId: id, date: { gte: addDays(dayInTimezone('UTC'), -1) } },
          select: { id: true, date: true, user: { select: { timezone: true } } },
        });
        const todays = candidates.filter((s) => s.date === dayInTimezone(s.user.timezone)).map((s) => s.id);
        if (todays.length) {
          await tx.dailyExerciseTarget.updateMany({ where: { id: { in: todays } }, data: { target: data.dailyTarget } });
        }
      }
      await recordChange(tx, null, 'EXERCISE', id);
      return updated;
    });
    res.json({ exercise });
  }),
);

/**
 * Deletion policy: an exercise that any user has logged is soft-deleted (hidden
 * everywhere except users' history and statistics, which keep their records).
 * An exercise with no activity at all is removed permanently.
 */
adminRouter.delete(
  '/exercises/:id',
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    const mode = await prisma.$transaction(async (tx) => {
      const exercise = await tx.exercise.findFirst({ where: { id, deletedAt: null }, select: { id: true } });
      if (!exercise) throw notFound('Exercise not found');
      await recordChange(tx, null, 'EXERCISE', id);
      const used =
        (await tx.repLog.count({ where: { exerciseId: id } })) +
        (await tx.durationSession.count({ where: { exerciseId: id } })) +
        (await tx.dailyExerciseTarget.count({ where: { exerciseId: id } }));
      if (used > 0) {
        await tx.exercise.update({ where: { id }, data: { deletedAt: new Date(), status: 'ARCHIVED' } });
        await tx.exerciseStatusHistory.create({ data: { exerciseId: id, status: 'ARCHIVED' } });
        return 'archived' as const;
      }
      await tx.exerciseTargetHistory.deleteMany({ where: { exerciseId: id } });
      await tx.exerciseStatusHistory.deleteMany({ where: { exerciseId: id } });
      await tx.exercise.delete({ where: { id } });
      return 'deleted' as const;
    });
    res.json({ result: mode });
  }),
);

const listUsersSchema = paginationSchema.extend({
  search: z.string().trim().max(100).optional(),
});

adminRouter.get(
  '/users',
  asyncHandler(async (req, res) => {
    const { page, pageSize, search } = parse(listUsersSchema, req.query);
    // instr() is a plain substring match: "_" and "%" in names are literal, unlike LIKE.
    const matches = search
      ? await prisma.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "User"
          WHERE instr("usernameKey", ${usernameKey(search)}) > 0 OR instr("email", ${search.toLowerCase()}) > 0`
      : null;
    const where: Prisma.UserWhereInput = matches ? { id: { in: matches.map((m) => m.id) } } : {};
    const [total, users] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: { id: true, username: true, email: true, role: true, createdAt: true },
      }),
    ]);
    const ids = users.map((u) => u.id);
    const [totals, days] = await Promise.all([
      prisma.repLog.groupBy({ by: ['userId'], where: { userId: { in: ids } }, _sum: { reps: true }, _max: { date: true } }),
      prisma.repLog.groupBy({ by: ['userId', 'date'], where: { userId: { in: ids } } }),
    ]);
    const totalMap = new Map(totals.map((t) => [t.userId, t]));
    const dayCount = new Map<string, number>();
    for (const d of days) dayCount.set(d.userId, (dayCount.get(d.userId) ?? 0) + 1);

    res.json({
      items: users.map((u) => ({
        ...u,
        totalReps: totalMap.get(u.id)?._sum.reps ?? 0,
        lastActive: totalMap.get(u.id)?._max.date ?? null,
        activeDays: dayCount.get(u.id) ?? 0,
      })),
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    });
  }),
);

/** Only regular USER accounts can be managed here; admin accounts (including the caller) are protected. */
async function findManagedUser(tx: Prisma.TransactionClient, id: string, callerId: string) {
  const user = await tx.user.findUnique({ where: { id }, select: { id: true, username: true, email: true, role: true } });
  if (!user) throw notFound('User not found');
  if (user.role !== 'USER' || user.id === callerId) {
    throw new HttpError(403, 'PROTECTED_ACCOUNT', 'Administrator accounts cannot be changed from user management');
  }
  return user;
}

/**
 * Deletion policy: the account is removed permanently together with everything that
 * belongs only to it (rep logs, timed sessions and daily target snapshots), in one transaction.
 * Shared data is untouched: exercises, their target history and other users' records.
 * Existing sessions die with the account, because every request re-loads the user.
 */
adminRouter.delete(
  '/users/:id',
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    const result = await prisma.$transaction(async (tx) => {
      const user = await findManagedUser(tx, id, req.user!.id);
      const logs = await tx.repLog.deleteMany({ where: { userId: user.id } });
      const days = await tx.dailyExerciseTarget.deleteMany({ where: { userId: user.id } });
      const sessions = await tx.durationSession.deleteMany({ where: { userId: user.id } });
      await tx.exercise.updateMany({ where: { createdById: user.id }, data: { createdById: null } });
      await tx.user.delete({ where: { id: user.id } });
      return { id: user.id, username: user.username, deletedLogs: logs.count, deletedDays: days.count, deletedSessions: sessions.count };
    });
    console.log(`[${new Date().toISOString()}] Admin ${req.user!.username} deleted user ${result.username} (${result.deletedLogs} logs)`);
    res.json({ deleted: result });
  }),
);

const resetPasswordSchema = z
  .object({ newPassword: passwordSchema, confirmPassword: z.string() })
  .strict()
  .refine((d) => d.newPassword === d.confirmPassword, { message: 'Passwords do not match', path: ['confirmPassword'] });

/**
 * Sets a new password for a user who forgot theirs (there is no email on a LAN).
 * All their current sessions end; they sign in with it directly and may keep it.
 */
adminRouter.post(
  '/users/:id/reset-password',
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    const data = parse(resetPasswordSchema, req.body);
    const passwordHash = await hashPassword(data.newPassword);
    await prisma.$transaction(async (tx) => {
      const user = await findManagedUser(tx, id, req.user!.id);
      await tx.user.update({
        where: { id: user.id },
        data: { passwordHash, tokenVersion: { increment: 1 } },
      });
    });
    res.status(204).end();
  }),
);
