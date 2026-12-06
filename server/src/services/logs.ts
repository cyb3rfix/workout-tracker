import { Prisma } from '@prisma/client';
import { prisma } from '../db.js';
import { dayInTimezone } from '../lib/dates.js';
import { badRequest, notFound } from '../lib/errors.js';
import { goalProgress, goalTotals, type EntrySplit, type GoalProgress } from '../lib/progress.js';
import { targetResolver } from './stats.js';
import { recordChange } from './changes.js';
import { sessionDTO, sessionSelect } from './sessions.js';

type LogUser = { id: string; timezone: string; createdAt: Date };
type Tx = Prisma.TransactionClient;

/** Exercises the user must do today: active, not deleted, and already available. */
export function activeExercisesWhere(today: string): Prisma.ExerciseWhereInput {
  return { status: 'ACTIVE', deletedAt: null, availableFrom: { lte: today } };
}

/**
 * Days a user may log: from the day their account was created up to today, both in their timezone.
 * Days are plain `YYYY-MM-DD` strings end to end, so no UTC/local conversion can shift them.
 */
export function loggableDays(user: LogUser) {
  return { from: dayInTimezone(user.timezone, user.createdAt), to: dayInTimezone(user.timezone) };
}

export function assertLoggableDay(user: LogUser, day: string) {
  const { from, to } = loggableDays(user);
  if (day > to) throw badRequest('DATE_IN_FUTURE', 'You cannot log a workout for a future day');
  // Today is always loggable, whatever the clocks say about the account's creation time.
  if (day < from && day !== to) throw badRequest('DATE_BEFORE_ACCOUNT', 'You cannot log a workout before your account was created');
}

/**
 * Whether an exercise could be done on `day`: it was ACTIVE at some point that day. Changes count on the
 * calendar day they happened in the user's timezone. Its first recorded status applies from `availableFrom`.
 */
function activeOn(history: { status: string; changedAt: Date }[], timezone: string, day: string): boolean {
  let inEffect = history[0]?.status;
  const changedThatDay: string[] = [];
  for (const h of history) {
    const d = dayInTimezone(timezone, h.changedAt);
    if (d < day) inEffect = h.status;
    else if (d === day) changedThatDay.push(h.status);
  }
  return inEffect === 'ACTIVE' || changedThatDay.includes('ACTIVE');
}

export type GoalType = 'REPS' | 'DURATION';
type GoalRow = { goalType: string; dailyTarget: number; targetSeconds: number | null; changedAt: Date };

/**
 * The goal of an exercise on `day`, from its goal history: the one in force at the end of the day (the last change
 * made on or before it; the first one before any change), every goal type that applied at some point that day,
 * and every duration goal of that day. A change of type made during a day leaves both kinds of entry possible for
 * that day, so a set logged or a session timed just before the change is never refused.
 */
export function goalOn(history: GoalRow[], timezone: string, day: string, fallback: Omit<GoalRow, 'changedAt'>) {
  let goal: Omit<GoalRow, 'changedAt'> = history[0] ?? fallback;
  for (const h of history) if (dayInTimezone(timezone, h.changedAt) < day) goal = h;
  const types = new Set<string>([goal.goalType]);
  const durations = goal.goalType === 'DURATION' && goal.targetSeconds ? [goal.targetSeconds] : [];
  for (const h of history) {
    if (dayInTimezone(timezone, h.changedAt) !== day) continue;
    goal = h;
    types.add(h.goalType);
    if (h.goalType === 'DURATION' && h.targetSeconds) durations.push(h.targetSeconds);
  }
  return { goal, types, durations };
}

const goalHistorySelect = {
  orderBy: { changedAt: 'asc' },
  select: { goalType: true, dailyTarget: true, targetSeconds: true, changedAt: true },
} as const;

/**
 * The exercises a user could log on `day`, each with the goal that applied then. Today uses the
 * live rules of the dashboard; a past day is answered from the status and goal history, so an
 * exercise that was later deactivated, archived or deleted stays available for the days it was active.
 * `goalTypes` lists every goal type of that day (see goalOn); `target` is the rep goal.
 */
export async function exercisesOn(db: Tx | typeof prisma, user: LogUser, day: string, onlyId?: string) {
  const today = dayInTimezone(user.timezone);
  const select = { id: true, name: true, icon: true, dailyTarget: true, goalType: true, targetSeconds: true, targetHistory: goalHistorySelect } as const;
  if (day === today) {
    const live = await db.exercise.findMany({
      where: { ...activeExercisesWhere(today), ...(onlyId ? { id: onlyId } : {}) },
      orderBy: [{ publishedAt: 'asc' }],
      select,
    });
    return live.map(({ targetHistory, ...e }) => {
      const { types, durations } = goalOn(targetHistory, user.timezone, day, e);
      return { ...e, target: e.dailyTarget, goalTypes: [...types.add(e.goalType)], durationTargets: durations };
    });
  }
  const candidates = await db.exercise.findMany({
    where: { availableFrom: { lte: day }, ...(onlyId ? { id: onlyId } : {}) },
    orderBy: [{ publishedAt: 'asc' }],
    select: { ...select, statusHistory: { orderBy: { changedAt: 'asc' }, select: { status: true, changedAt: true } } },
  });
  return candidates
    .filter((e) => activeOn(e.statusHistory, user.timezone, day))
    .map(({ statusHistory: _s, targetHistory, ...e }) => {
      const { goal, types, durations } = goalOn(targetHistory, user.timezone, day, e);
      return {
        ...e,
        goalType: goal.goalType,
        dailyTarget: goal.dailyTarget,
        targetSeconds: goal.targetSeconds,
        target: goal.dailyTarget,
        goalTypes: [...types],
        durationTargets: durations,
      };
    });
}

export async function loggableExercise(tx: Tx, user: LogUser, day: string, exerciseId: string) {
  const [exercise] = await exercisesOn(tx, user, day, exerciseId);
  if (!exercise) {
    throw badRequest(
      'EXERCISE_UNAVAILABLE',
      day === dayInTimezone(user.timezone) ? 'This exercise is not available today' : 'This exercise was not available on that day',
    );
  }
  return exercise;
}

/** Reps can only be logged for an exercise counted in repetitions that day (a timed one records sessions). */
async function repExercise(tx: Tx, user: LogUser, day: string, exerciseId: string) {
  const exercise = await loggableExercise(tx, user, day, exerciseId);
  if (!exercise.goalTypes.includes('REPS')) {
    throw badRequest('GOAL_TYPE_MISMATCH', 'This exercise is timed: record a session instead of repetitions');
  }
  return exercise;
}

/**
 * Freezes the target for (user, exercise, day). Today follows the current target; a past day keeps an
 * existing snapshot, or gets the target that was in force then, so later admin edits never rewrite it.
 */
async function snapshotTarget(tx: Tx, user: LogUser, exerciseId: string, day: string, target: number) {
  const key = { userId_exerciseId_date: { userId: user.id, exerciseId, date: day } };
  const isToday = day === dayInTimezone(user.timezone);
  await tx.dailyExerciseTarget.upsert({
    where: key,
    create: { userId: user.id, exerciseId, date: day, target },
    update: isToday ? { target } : {},
  });
}

/** Removes a day's target snapshot once no log of that exercise remains on that day. */
async function dropEmptySnapshot(tx: Tx, userId: string, exerciseId: string, date: string) {
  const left = await tx.repLog.count({ where: { userId, exerciseId, date } });
  if (!left) await tx.dailyExerciseTarget.deleteMany({ where: { userId, exerciseId, date } });
}

/** BACKDATED when the workout day is before the day the entry was typed in (both in the user's timezone). */
const entryTypeFor = (user: LogUser, date: string, enteredAt: Date) =>
  date < dayInTimezone(user.timezone, enteredAt) ? 'BACKDATED' : 'NORMAL';

/**
 * Progress of a timed exercise on one day: every session of the day is added up (lib/progress), so a goal can be
 * reached in several sessions, and the sessions that begin after it was met are extra sessions.
 */
export function durationProgress(sessions: { durationSeconds: number }[], targetSeconds: number) {
  const g = goalProgress(targetSeconds, sessions.map((x) => x.durationSeconds));
  return { ...g, progress: g.required ? Math.round((g.actual / g.required) * 100) : 0, best: sessions.reduce((m, x) => Math.max(m, x.durationSeconds), 0) };
}

/** NOT_STARTED / IN_PROGRESS / COMPLETED, as before; "goal met and more" is told apart by `goal.state`. */
const legacyStatus = (g: GoalProgress) => (g.completed ? 'COMPLETED' : g.actual > 0 ? 'IN_PROGRESS' : 'NOT_STARTED');
const goalOf = ({ entries: _e, ...g }: GoalProgress & { entries: unknown }): GoalProgress => g;

export async function getDashboard(user: LogUser) {
  const today = dayInTimezone(user.timezone);
  const [exercises, logs, sessions] = await Promise.all([
    prisma.exercise.findMany({
      where: activeExercisesWhere(today),
      orderBy: [{ publishedAt: 'asc' }],
      select: { id: true, name: true, description: true, icon: true, dailyTarget: true, goalType: true, targetSeconds: true },
    }),
    prisma.repLog.findMany({
      where: { userId: user.id, date: today },
      orderBy: { createdAt: 'asc' },
      select: { id: true, exerciseId: true, reps: true, note: true, createdAt: true, updatedAt: true },
    }),
    prisma.durationSession.findMany({
      where: { userId: user.id, date: today },
      orderBy: { startedAt: 'asc' },
      select: sessionSelect,
    }),
  ]);

  // Each exercise is measured against its own goal only; the day totals add those per-exercise results.
  const items = exercises.map((e) => {
    if (e.goalType === 'DURATION' && e.targetSeconds) {
      const own = sessions.filter((x) => x.exerciseId === e.id);
      const g = durationProgress(own, e.targetSeconds);
      return {
        ...e,
        completed: 0,
        remaining: 0,
        progress: g.progress,
        status: legacyStatus(g),
        goal: goalOf(g),
        logs: [],
        bestSeconds: g.best,
        secondsDone: g.actual,
        sessions: own.map((x, i) => ({ ...sessionDTO(x), split: g.entries[i] })),
      };
    }
    const exLogs = logs.filter((l) => l.exerciseId === e.id);
    const g = goalProgress(e.dailyTarget, exLogs.map((l) => l.reps));
    return {
      ...e,
      goalType: 'REPS',
      completed: g.actual,
      remaining: g.remaining,
      progress: Math.round((g.actual / e.dailyTarget) * 100),
      status: legacyStatus(g),
      goal: goalOf(g),
      logs: exLogs.map(({ exerciseId: _omit, ...l }, i) => ({ ...l, split: g.entries[i] })),
    };
  });

  // Repetitions and time are never added together: each has its own totals.
  const reps = items.filter((i) => i.goalType === 'REPS');
  const timed = items.filter((i) => i.goalType === 'DURATION');
  const repTotals = goalTotals(reps.map((i) => i.goal));
  const timeTotals = goalTotals(timed.map((i) => i.goal));
  // Each timed exercise weighs as much as one rep exercise; with none, this is the reps-only formula.
  const repShare = repTotals.required ? repTotals.counted / repTotals.required : 0;
  const timedShare = timed.reduce((s, i) => s + i.goal.counted / i.goal.required, 0);
  const parts = reps.length + timed.length;
  return {
    date: today,
    // First day the "Add previous workout" form accepts.
    loggableFrom: loggableDays(user).from,
    exercises: items,
    summary: {
      exercises: items.length,
      completedExercises: items.filter((i) => i.goal.completed).length,
      repsToday: repTotals.actual,
      secondsToday: timeTotals.actual,
      // Capped per exercise so going over one target cannot hide another unfinished one.
      overallProgress: parts ? Math.round(((repShare * reps.length + timedShare) / parts) * 100) : 0,
      reps: repTotals,
      time: timeTotals,
    },
  };
}

export interface CreateLogInput {
  /** Offline entries bring their own id (a UUID made on the device), so later edits can refer to it. */
  id?: string;
  exerciseId: string;
  reps: number;
  note?: string | null;
  clientRequestId?: string;
  date?: string;
  /** Offline entries: the day the user typed it in (device clock). Only moves the NORMAL/BACKDATED label. */
  enteredOn?: string;
}

/**
 * Creates a log inside the caller's transaction: checks the day and the exercise's availability on it,
 * freezes that day's target and records the change for other devices.
 */
export async function createLogTx(tx: Tx, user: LogUser, input: CreateLogInput) {
  const today = dayInTimezone(user.timezone);
  const day = input.date ?? today;
  assertLoggableDay(user, day);
  const exercise = await repExercise(tx, user, day, input.exerciseId);
  await snapshotTarget(tx, user, exercise.id, day, exercise.target);
  // An entry made offline on its workout day stays NORMAL even if it reaches the server a day later.
  const enteredOn = input.enteredOn && input.enteredOn >= day && input.enteredOn <= today ? input.enteredOn : today;
  const log = await tx.repLog.create({
    data: {
      ...(input.id ? { id: input.id } : {}),
      userId: user.id,
      exerciseId: exercise.id,
      date: day,
      reps: input.reps,
      note: input.note || null,
      clientRequestId: input.clientRequestId ?? null,
      entryType: day < enteredOn ? 'BACKDATED' : 'NORMAL',
    },
  });
  await recordChange(tx, user.id, 'LOG', log.id);
  return log;
}

export async function createLog(user: LogUser, input: CreateLogInput) {
  const today = dayInTimezone(user.timezone);
  const day = input.date ?? today;

  // Idempotent retry: the same clientRequestId returns the already-created log.
  if (input.clientRequestId) {
    const existing = await prisma.repLog.findUnique({
      where: { userId_clientRequestId: { userId: user.id, clientRequestId: input.clientRequestId } },
    });
    if (existing) return { log: existing, created: false };
  }
  assertLoggableDay(user, day);

  try {
    const log = await prisma.$transaction((tx) => createLogTx(tx, user, { ...input, enteredOn: undefined }));
    return { log, created: true };
  } catch (err) {
    // Two concurrent retries with the same key: the loser returns the winner's row.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002' && input.clientRequestId) {
      const existing = await prisma.repLog.findUnique({
        where: { userId_clientRequestId: { userId: user.id, clientRequestId: input.clientRequestId } },
      });
      if (existing) return { log: existing, created: false };
    }
    throw err;
  }
}

/**
 * Edits one of the user's own logs, on any day. Ownership is part of every query (id + userId), so
 * another user's log id yields 404 and leaks nothing. Moving a log to another day or exercise is
 * checked exactly like a new entry (day range, availability on that day) and keeps snapshots tidy.
 */
export type UpdateLogInput = { reps?: number; note?: string | null; date?: string; exerciseId?: string };

export function updateLog(user: LogUser, id: string, input: UpdateLogInput) {
  return prisma.$transaction(async (tx) => {
    const log = await tx.repLog.findFirst({ where: { id, userId: user.id } });
    if (!log) throw notFound('Log not found');
    return updateLogTx(tx, user, log, input);
  });
}

/** Applies an edit to a log the caller has already loaded (and checked the ownership of) in `tx`. */
export async function updateLogTx(
  tx: Tx,
  user: LogUser,
  log: { id: string; date: string; exerciseId: string; createdAt: Date },
  input: UpdateLogInput,
) {
  const id = log.id;
  const date = input.date ?? log.date;
  const exerciseId = input.exerciseId ?? log.exerciseId;
  const moved = date !== log.date || exerciseId !== log.exerciseId;

  if (moved) {
    assertLoggableDay(user, date);
    const exercise = await repExercise(tx, user, date, exerciseId);
    await snapshotTarget(tx, user, exercise.id, date, exercise.target);
  }
  await tx.repLog.updateMany({
    where: { id, userId: user.id },
    data: {
      ...(input.reps !== undefined ? { reps: input.reps } : {}),
      ...(input.note !== undefined ? { note: input.note || null } : {}),
      ...(moved ? { date, exerciseId, entryType: entryTypeFor(user, date, log.createdAt) } : {}),
      // Every edit is a new revision, so a device editing an older one is detected as a conflict.
      version: { increment: 1 },
    },
  });
  if (moved) await dropEmptySnapshot(tx, user.id, log.exerciseId, log.date);
  await recordChange(tx, user.id, 'LOG', id);
  return tx.repLog.findUniqueOrThrow({ where: { id } });
}

export async function deleteLog(user: LogUser, id: string) {
  await prisma.$transaction(async (tx) => {
    const log = await tx.repLog.findFirst({ where: { id, userId: user.id }, select: { id: true, exerciseId: true, date: true } });
    if (!log) throw notFound('Log not found');
    await deleteLogTx(tx, user.id, log);
  });
}

export async function deleteLogTx(tx: Tx, userId: string, log: { id: string; exerciseId: string; date: string }) {
  await tx.repLog.deleteMany({ where: { id: log.id, userId } });
  await dropEmptySnapshot(tx, userId, log.exerciseId, log.date);
  await recordChange(tx, userId, 'LOG', log.id);
}

/** The user's individual entries, newest workout day first, for the history list (edit/delete). */
/**
 * How each listed log divides between its day's goal and extra reps: all logs of the same (exercise, day), in the
 * order they were entered, measured against that day's frozen target (lib/progress). Null when there is no target.
 */
async function logSplits(user: LogUser, page: { exerciseId: string; date: string }[]) {
  const out = new Map<string, EntrySplit>();
  if (!page.length) return out;
  const today = dayInTimezone(user.timezone);
  const pairs = [...new Map(page.map((l) => [`${l.exerciseId}|${l.date}`, { exerciseId: l.exerciseId, date: l.date }])).values()];
  const [sameDay, resolveTarget] = await Promise.all([
    prisma.repLog.findMany({ where: { userId: user.id, OR: pairs }, orderBy: { createdAt: 'asc' }, select: { id: true, exerciseId: true, date: true, reps: true } }),
    targetResolver(user.id, today, [...new Set(pairs.map((p) => p.exerciseId))]),
  ]);
  for (const { exerciseId, date } of pairs) {
    const target = resolveTarget(exerciseId, date);
    if (target === null) continue;
    const own = sameDay.filter((l) => l.exerciseId === exerciseId && l.date === date);
    goalProgress(target, own.map((l) => l.reps)).entries.forEach((split, i) => out.set(own[i].id, split));
  }
  return out;
}

export async function listLogs(user: LogUser, page: number, pageSize: number) {
  const where = { userId: user.id };
  const [total, logs] = await Promise.all([
    prisma.repLog.count({ where }),
    prisma.repLog.findMany({
      where,
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        date: true,
        exerciseId: true,
        reps: true,
        note: true,
        entryType: true,
        createdAt: true,
        updatedAt: true,
        exercise: { select: { name: true, icon: true } },
      },
    }),
  ]);
  const splits = await logSplits(user, logs);
  return {
    items: logs.map(({ exercise, ...l }) => ({ ...l, exerciseName: exercise.name, icon: exercise.icon, split: splits.get(l.id) ?? null })),
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}
