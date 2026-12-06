import { Prisma } from '@prisma/client';
import { prisma } from '../db.js';
import { dayInTimezone } from '../lib/dates.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { goalProgress, timedDayTarget, type EntrySplit } from '../lib/progress.js';
import { recordChange } from './changes.js';
import { assertLoggableDay, loggableExercise } from './logs.js';

/*
 * Timed sessions of DURATION exercises. A session is recorded once, when the user presses Finish, with the
 * time measured on the device from timestamps. Its id is a UUID made on the device, so the same session sent
 * twice (double tap, lost response, offline replay) is stored once. Durations live only in this table, in
 * whole seconds, and are never added to repetitions.
 */

type User = { id: string; timezone: string; createdAt: Date };
type Tx = Prisma.TransactionClient;

/** Longest session stored (24 h). The timer itself never stops; a longer one is offered as interrupted. */
export const SESSION_MAX_SECONDS = 86_400;

export const sessionSelect = {
  id: true,
  exerciseId: true,
  date: true,
  targetSeconds: true,
  durationSeconds: true,
  extraSeconds: true,
  goalAchieved: true,
  startedAt: true,
  completedAt: true,
  entryType: true,
  createdAt: true,
} satisfies Prisma.DurationSessionSelect;
type SessionRow = Prisma.DurationSessionGetPayload<{ select: typeof sessionSelect }>;

export const sessionDTO = (x: SessionRow) => ({
  id: x.id,
  exerciseId: x.exerciseId,
  date: x.date,
  targetSeconds: x.targetSeconds,
  durationSeconds: x.durationSeconds,
  extraSeconds: x.extraSeconds,
  goalAchieved: x.goalAchieved,
  startedAt: x.startedAt.toISOString(),
  completedAt: x.completedAt.toISOString(),
  entryType: x.entryType,
  createdAt: x.createdAt.toISOString(),
});
export type SessionDTO = ReturnType<typeof sessionDTO>;

export interface CreateSessionInput {
  id: string;
  exerciseId: string;
  /** Workout day (the day the session started, in the user's timezone). */
  date: string;
  /** The goal shown on the timer. Used only when it is a goal that applied that day (see below). */
  targetSeconds: number;
  durationSeconds: number;
  startedAt: string;
  completedAt: string;
  /** Offline sessions: the day the user finished it (device clock). Only moves the NORMAL/BACKDATED label. */
  enteredOn?: string;
}

/**
 * Stores a finished session inside the caller's transaction. Idempotent on the id: the same user sending the
 * same session again gets the stored row back. The goal is frozen with the session; the server decides it.
 */
export async function createSessionTx(tx: Tx, user: User, input: CreateSessionInput) {
  const existing = await tx.durationSession.findUnique({ where: { id: input.id }, select: { ...sessionSelect, userId: true } });
  if (existing) {
    // Another account's id behaves like a taken id and reveals nothing about that session.
    if (existing.userId !== user.id) throw conflict('ID_TAKEN', 'This session id is already in use');
    const { userId: _u, ...own } = existing;
    return { session: own, created: false };
  }

  const started = new Date(input.startedAt);
  const completed = new Date(input.completedAt);
  if (completed.getTime() < started.getTime()) throw badRequest('VALIDATION_ERROR', 'A session cannot end before it starts');
  // The stored time may be shorter than start→finish (an interrupted session saved up to when it was last seen),
  // never longer.
  if (input.durationSeconds > Math.ceil((completed.getTime() - started.getTime()) / 1000) + 2) {
    throw badRequest('VALIDATION_ERROR', 'The duration is longer than the time between start and finish');
  }

  const today = dayInTimezone(user.timezone);
  assertLoggableDay(user, input.date);
  const exercise = await loggableExercise(tx, user, input.date, input.exerciseId);
  // An exercise that has never had a duration goal never showed a timer: nothing legitimate to keep.
  if (!exercise.durationTargets.length && !(await tx.exerciseTargetHistory.count({ where: { exerciseId: exercise.id, goalType: 'DURATION' } }))) {
    throw badRequest('GOAL_TYPE_MISMATCH', 'This exercise is counted in repetitions, not time');
  }
  // A goal that applied that day keeps the session's own goal (an admin edit mid-session does not change it);
  // otherwise that day's goal is used. A session of an exercise that switched to repetitions while the timer
  // ran (e.g. offline) is still kept, with its own goal: unsynced work is never thrown away.
  const target = exercise.durationTargets.includes(input.targetSeconds)
    ? input.targetSeconds
    : (exercise.durationTargets.at(-1) ?? input.targetSeconds);
  const enteredOn = input.enteredOn && input.enteredOn >= input.date && input.enteredOn <= today ? input.enteredOn : today;

  const session = await tx.durationSession.create({
    data: {
      id: input.id,
      userId: user.id,
      exerciseId: exercise.id,
      date: input.date,
      targetSeconds: target,
      durationSeconds: input.durationSeconds,
      extraSeconds: Math.max(0, input.durationSeconds - target),
      goalAchieved: input.durationSeconds >= target,
      startedAt: started,
      completedAt: completed,
      entryType: input.date < enteredOn ? 'BACKDATED' : 'NORMAL',
    },
    select: sessionSelect,
  });
  await recordChange(tx, user.id, 'SESSION', session.id);
  return { session, created: true };
}

export async function createSession(user: User, input: CreateSessionInput) {
  try {
    return await prisma.$transaction((tx) => createSessionTx(tx, user, { ...input, enteredOn: undefined }));
  } catch (err) {
    // Two copies of the same session racing: the loser returns the winner's row.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const winner = await prisma.durationSession.findFirst({ where: { id: input.id, userId: user.id }, select: sessionSelect });
      if (winner) return { session: winner, created: false };
      throw conflict('ID_TAKEN', 'This session id is already in use');
    }
    throw err;
  }
}

/** Deletes one of the user's own sessions; an unknown id or someone else's is "already gone". */
export async function deleteSessionTx(tx: Tx, userId: string, id: string) {
  const { count } = await tx.durationSession.deleteMany({ where: { id, userId } });
  if (count) await recordChange(tx, userId, 'SESSION', id);
  return count > 0;
}

export async function deleteSession(user: User, id: string) {
  const deleted = await prisma.$transaction((tx) => deleteSessionTx(tx, user.id, id));
  if (!deleted) throw notFound('Session not found');
}

/**
 * How each listed session divides between its day's goal and extra time: all sessions of the same (exercise, day),
 * in the order they started, against that day's goal (lib/progress: today the current goal, otherwise the goal of
 * the day's last session). A session that began after the goal was met is an extra session.
 */
async function sessionSplits(user: User, page: { exerciseId: string; date: string }[]) {
  const out = new Map<string, EntrySplit>();
  if (!page.length) return out;
  const today = dayInTimezone(user.timezone);
  const pairs = [...new Map(page.map((x) => [`${x.exerciseId}|${x.date}`, { exerciseId: x.exerciseId, date: x.date }])).values()];
  const [sameDay, live] = await Promise.all([
    prisma.durationSession.findMany({
      where: { userId: user.id, OR: pairs },
      orderBy: { startedAt: 'asc' },
      select: { id: true, exerciseId: true, date: true, durationSeconds: true, targetSeconds: true, startedAt: true },
    }),
    prisma.exercise.findMany({ where: { id: { in: pairs.map((p) => p.exerciseId) }, goalType: 'DURATION' }, select: { id: true, targetSeconds: true } }),
  ]);
  const liveTarget = new Map(live.map((e) => [e.id, e.targetSeconds]));
  for (const { exerciseId, date } of pairs) {
    const own = sameDay.filter((x) => x.exerciseId === exerciseId && x.date === date).map((x) => ({ ...x, startedAt: x.startedAt.toISOString() }));
    const target = timedDayTarget(own, date === today ? (liveTarget.get(exerciseId) ?? null) : null);
    goalProgress(target, own.map((x) => x.durationSeconds)).entries.forEach((split, i) => out.set(own[i].id, split));
  }
  return out;
}

/** The user's sessions, newest first, for the history list. */
export async function listSessions(user: User, page: number, pageSize: number) {
  const where = { userId: user.id };
  const [total, rows] = await Promise.all([
    prisma.durationSession.count({ where }),
    prisma.durationSession.findMany({
      where,
      orderBy: [{ date: 'desc' }, { startedAt: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: { ...sessionSelect, exercise: { select: { name: true, icon: true } } },
    }),
  ]);
  const splits = await sessionSplits(user, rows);
  return {
    items: rows.map(({ exercise, ...x }) => ({ ...sessionDTO(x), exerciseName: exercise.name, icon: exercise.icon, split: splits.get(x.id) ?? null })),
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}
