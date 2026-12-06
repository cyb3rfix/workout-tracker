import { Prisma } from '@prisma/client';
import { prisma } from '../db.js';
import { addDays, dayInTimezone, daysBetweenInclusive } from '../lib/dates.js';
import { goalProgress, timedDayTarget } from '../lib/progress.js';

/*
 * Statistics definitions (all derived from RepLog rows in the database):
 *
 *  - Total reps          SUM(reps) over all of the user's logs.
 *  - Active days         Number of distinct days with at least one log.
 *  - Daily average       Total reps ÷ calendar days from the first logged day to today (inclusive).
 *                        Rest days therefore lower the average; active days are reported separately.
 *  - Active-day average  Total reps ÷ active days.
 *  - Exercise average    Exercise total ÷ days on which that exercise was logged.
 *  - Goal completed      A (day, exercise) pair whose summed reps ≥ the target that applied that day,
 *                        read from the DailyExerciseTarget snapshot. An admin edit refreshes only
 *                        today's snapshots, so past days are never rewritten.
 *                        Only days that have logs count, so future days and days before an exercise
 *                        became available are never counted.
 */

interface DayExerciseRow {
  date: string;
  exerciseId: string;
  reps: number;
  logs: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

async function dayExerciseTotals(userId: string, today: string, from?: string): Promise<DayExerciseRow[]> {
  const rows = await prisma.repLog.groupBy({
    by: ['date', 'exerciseId'],
    where: { userId, date: { lte: today, ...(from ? { gte: from } : {}) } },
    _sum: { reps: true },
    _count: { _all: true },
    orderBy: [{ date: 'asc' }],
  });
  return rows.map((r) => ({ date: r.date, exerciseId: r.exerciseId, reps: r._sum.reps ?? 0, logs: r._count._all }));
}

/** Resolves the target that applied to each (exercise, day) pair from the stored snapshots. */
export async function targetResolver(userId: string, today: string, exerciseIds: string[]) {
  const snapshots = await prisma.dailyExerciseTarget.findMany({
    where: { userId, exerciseId: { in: exerciseIds }, date: { lte: today } },
    select: { exerciseId: true, date: true, target: true },
  });
  const snap = new Map(snapshots.map((s) => [`${s.exerciseId}|${s.date}`, s.target]));
  return (exerciseId: string, date: string): number | null => snap.get(`${exerciseId}|${date}`) ?? null;
}

export async function getSummary(user: { id: string; timezone: string; createdAt: Date }) {
  const today = dayInTimezone(user.timezone);
  const rows = await dayExerciseTotals(user.id, today);
  const resolveTarget = await targetResolver(user.id, today, [...new Set(rows.map((r) => r.exerciseId))]);

  const perDay = new Map<string, number>();
  const exercises = new Set<string>();
  let totalReps = 0;
  let totalLogs = 0;
  let goalsCompleted = 0;
  for (const r of rows) {
    totalReps += r.reps;
    totalLogs += r.logs;
    exercises.add(r.exerciseId);
    perDay.set(r.date, (perDay.get(r.date) ?? 0) + r.reps);
    const target = resolveTarget(r.exerciseId, r.date);
    if (target !== null && r.reps >= target) goalsCompleted++;
  }

  const days = [...perDay.keys()].sort();
  const firstActiveDay = days[0] ?? null;
  const lastActiveDay = days.at(-1) ?? null;
  const activeDays = days.length;
  const calendarDays = firstActiveDay ? daysBetweenInclusive(firstActiveDay, today) : 0;

  // Streaks of consecutive active days. The current streak survives until the end of today.
  let bestStreak = 0;
  let run = 0;
  let prev: string | null = null;
  for (const d of days) {
    run = prev && addDays(prev, 1) === d ? run + 1 : 1;
    bestStreak = Math.max(bestStreak, run);
    prev = d;
  }
  let currentStreak = 0;
  if (lastActiveDay === today || lastActiveDay === addDays(today, -1)) {
    let cursor = lastActiveDay;
    while (perDay.has(cursor)) {
      currentStreak++;
      cursor = addDays(cursor, -1);
    }
  }

  let bestDay: { date: string; reps: number } | null = null;
  // Days are in ascending order, so ties resolve to the most recent day.
  for (const [date, reps] of perDay) if (!bestDay || reps >= bestDay.reps) bestDay = { date, reps };

  return {
    today,
    accountCreatedAt: user.createdAt.toISOString(),
    totalReps,
    totalLogs,
    exercisesPracticed: exercises.size,
    activeDays,
    calendarDays,
    firstActiveDay,
    lastActiveDay,
    dailyAverage: calendarDays ? round1(totalReps / calendarDays) : 0,
    activeDayAverage: activeDays ? round1(totalReps / activeDays) : 0,
    goalsCompleted,
    currentStreak,
    bestStreak,
    bestDay,
    todayReps: perDay.get(today) ?? 0,
  };
}

export async function getExerciseStats(user: { id: string; timezone: string }) {
  const today = dayInTimezone(user.timezone);
  const rows = await dayExerciseTotals(user.id, today);
  const ids = [...new Set(rows.map((r) => r.exerciseId))];
  const [resolveTarget, exercises] = await Promise.all([
    targetResolver(user.id, today, ids),
    prisma.exercise.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, icon: true, status: true, dailyTarget: true, deletedAt: true },
    }),
  ]);

  const agg = new Map<string, { totalReps: number; daysPracticed: number; lastDate: string; goalsCompleted: number; bestDay: number }>();
  for (const r of rows) {
    const a = agg.get(r.exerciseId) ?? { totalReps: 0, daysPracticed: 0, lastDate: r.date, goalsCompleted: 0, bestDay: 0 };
    a.totalReps += r.reps;
    a.daysPracticed += 1;
    a.lastDate = r.date > a.lastDate ? r.date : a.lastDate;
    a.bestDay = Math.max(a.bestDay, r.reps);
    const target = resolveTarget(r.exerciseId, r.date);
    if (target !== null && r.reps >= target) a.goalsCompleted++;
    agg.set(r.exerciseId, a);
  }

  return exercises
    .map((e) => {
      const a = agg.get(e.id)!;
      return {
        exerciseId: e.id,
        name: e.name,
        icon: e.icon,
        status: e.deletedAt ? 'DELETED' : e.status,
        currentTarget: e.dailyTarget,
        totalReps: a.totalReps,
        daysPracticed: a.daysPracticed,
        averagePerDay: round1(a.totalReps / a.daysPracticed),
        lastPracticed: a.lastDate,
        goalsCompleted: a.goalsCompleted,
        bestDay: a.bestDay,
      };
    })
    .sort((x, y) => y.totalReps - x.totalReps);
}

/** Paginated (day, exercise) history, newest first. Read-only by design. */
export async function getHistory(user: { id: string; timezone: string }, page: number, pageSize: number) {
  const today = dayInTimezone(user.timezone);
  const offset = (page - 1) * pageSize;
  const [items, countRows] = await Promise.all([
    prisma.$queryRaw<{ date: string; exerciseId: string; reps: bigint | number; logs: bigint | number }[]>(Prisma.sql`
      SELECT "date", "exerciseId", SUM("reps") AS reps, COUNT(*) AS logs
      FROM "RepLog"
      WHERE "userId" = ${user.id} AND "date" <= ${today}
      GROUP BY "date", "exerciseId"
      ORDER BY "date" DESC, reps DESC
      LIMIT ${pageSize} OFFSET ${offset}`),
    prisma.$queryRaw<{ total: bigint | number }[]>(Prisma.sql`
      SELECT COUNT(*) AS total FROM (
        SELECT 1 FROM "RepLog" WHERE "userId" = ${user.id} AND "date" <= ${today} GROUP BY "date", "exerciseId"
      )`),
  ]);

  const ids = [...new Set(items.map((i) => i.exerciseId))];
  const [resolveTarget, exercises] = await Promise.all([
    targetResolver(user.id, today, ids),
    prisma.exercise.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, icon: true } }),
  ]);
  const byId = new Map(exercises.map((e) => [e.id, e]));
  const total = Number(countRows[0]?.total ?? 0);

  return {
    items: items.map((i) => {
      const reps = Number(i.reps);
      const target = resolveTarget(i.exerciseId, i.date);
      const ex = byId.get(i.exerciseId);
      return {
        date: i.date,
        exerciseId: i.exerciseId,
        exerciseName: ex?.name ?? '—',
        icon: ex?.icon ?? 'dumbbell',
        reps,
        logs: Number(i.logs),
        target,
        completed: target !== null && reps >= target,
        // Reps beyond that day's goal of this exercise (never moved to another exercise).
        extra: target !== null ? goalProgress(target, [reps]).extra : 0,
      };
    }),
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export const RANGE_DAYS = { '7d': 7, '30d': 30, '90d': 90, '365d': 365 } as const;
export type Range = keyof typeof RANGE_DAYS | 'all';

/** Zero-filled per-day series for charts. */
export async function getTimeline(user: { id: string; timezone: string }, range: Range) {
  const today = dayInTimezone(user.timezone);
  let from: string;
  if (range === 'all') {
    const first = await prisma.repLog.findFirst({
      where: { userId: user.id },
      orderBy: { date: 'asc' },
      select: { date: true },
    });
    from = first?.date ?? today;
    // Keep the payload bounded for very old accounts.
    const cap = addDays(today, -(3 * 365 - 1));
    if (from < cap) from = cap;
  } else {
    from = addDays(today, -(RANGE_DAYS[range] - 1));
  }

  const rows = await dayExerciseTotals(user.id, today, from);
  const ids = [...new Set(rows.map((r) => r.exerciseId))];
  const exercises = await prisma.exercise.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });

  const byDay = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const day = byDay.get(r.date) ?? {};
    day[r.exerciseId] = r.reps;
    byDay.set(r.date, day);
  }

  const days: { date: string; total: number; byExercise: Record<string, number> }[] = [];
  for (let d = from; d <= today; d = addDays(d, 1)) {
    const byExercise = byDay.get(d) ?? {};
    days.push({ date: d, total: Object.values(byExercise).reduce((s, n) => s + n, 0), byExercise });
  }

  const total = days.reduce((s, d) => s + d.total, 0);
  const activeDays = days.filter((d) => d.total > 0).length;
  return {
    range,
    from,
    to: today,
    exercises: exercises.map((e) => ({ id: e.id, name: e.name })),
    days,
    totals: {
      reps: total,
      activeDays,
      dailyAverage: days.length ? round1(total / days.length) : 0,
      activeDayAverage: activeDays ? round1(total / activeDays) : 0,
    },
  };
}

/*
 * Timed statistics (DurationSession rows only; never mixed with repetitions):
 *
 *  - Total time        SUM(durationSeconds) over all of the user's sessions.
 *  - Sessions          Number of finished sessions.
 *  - Goals achieved    (day, exercise) pairs whose sessions, added together, reached that day's goal.
 *  - Average           Total time / sessions.
 *  - Best              Longest single session.
 *  - Counted / extra   Per (day, exercise): min(time, goal) and max(time − goal, 0), then added up (lib/progress).
 *                      Extra time of one exercise never counts toward another one's goal.
 *  - Extra sessions    Sessions that began after that day's goal had already been met.
 *  - Day goal          Today: the exercise's current goal; any other day: the goal frozen with its last session.
 *  - Series            Seconds per day over the range (zero-filled), by the session's workout day.
 */
export async function getTimedStats(user: { id: string; timezone: string }, range: Range) {
  const today = dayInTimezone(user.timezone);
  const rows = await prisma.durationSession.findMany({
    where: { userId: user.id, date: { lte: today } },
    orderBy: [{ date: 'asc' }, { startedAt: 'asc' }],
    select: { exerciseId: true, date: true, durationSeconds: true, targetSeconds: true, startedAt: true },
  });
  const sessions = rows.map((x) => ({ ...x, startedAt: x.startedAt.toISOString() }));
  const live = await prisma.exercise.findMany({
    where: { id: { in: [...new Set(sessions.map((x) => x.exerciseId))] }, goalType: 'DURATION' },
    select: { id: true, targetSeconds: true },
  });
  return timedStatsFrom(sessions, new Map(live.map((e) => [e.id, e.targetSeconds])), today, range, async (ids) => {
    const exercises = await prisma.exercise.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, icon: true, status: true, deletedAt: true, goalType: true, targetSeconds: true },
    });
    return exercises.map((e) => ({ ...e, status: e.deletedAt ? 'DELETED' : e.status, currentTargetSeconds: e.goalType === 'DURATION' ? e.targetSeconds : null }));
  });
}

type TimedRow = { exerciseId: string; date: string; durationSeconds: number; targetSeconds: number; startedAt: string };

/** The arithmetic of getTimedStats, on sessions sorted by day then start (client/src/offline/queries mirrors it). */
async function timedStatsFrom(
  sessions: TimedRow[],
  liveTargets: Map<string, number | null>,
  today: string,
  range: Range,
  loadExercises: (ids: string[]) => Promise<{ id: string; name: string; icon: string; status: string; currentTargetSeconds: number | null }[]>,
) {
  let from = range === 'all' ? (sessions[0]?.date ?? today) : addDays(today, -(RANGE_DAYS[range] - 1));
  const cap = addDays(today, -(3 * 365 - 1));
  if (from < cap) from = cap;

  type Agg = { sessions: number; totalSeconds: number; bestSeconds: number; achieved: number; countedSeconds: number; extraSeconds: number; extraSessions: number; lastDate: string };
  const blank = (): Agg => ({ sessions: 0, totalSeconds: 0, bestSeconds: 0, achieved: 0, countedSeconds: 0, extraSeconds: 0, extraSessions: 0, lastDate: '' });
  const all = blank();
  const per = new Map<string, Agg>();
  const perDay = new Map<string, number>();
  let todaySeconds = 0;
  // One (day, exercise) at a time: its own goal, its own sessions.
  const groups = new Map<string, TimedRow[]>();
  for (const x of sessions) {
    const k = `${x.date}|${x.exerciseId}`;
    groups.set(k, [...(groups.get(k) ?? []), x]);
  }
  for (const group of groups.values()) {
    const { date, exerciseId } = group[0];
    const target = timedDayTarget(group, date === today ? (liveTargets.get(exerciseId) ?? null) : null);
    const g = goalProgress(target, group.map((x) => x.durationSeconds));
    const a = per.get(exerciseId) ?? blank();
    per.set(exerciseId, a);
    for (const agg of [all, a]) {
      agg.sessions += group.length;
      agg.totalSeconds += g.actual;
      agg.bestSeconds = Math.max(agg.bestSeconds, ...group.map((x) => x.durationSeconds));
      agg.achieved += g.completed ? 1 : 0;
      agg.countedSeconds += g.counted;
      agg.extraSeconds += g.extra;
      agg.extraSessions += g.entries.filter((e) => e.extraEntry).length;
      if (date > agg.lastDate) agg.lastDate = date;
    }
    if (date >= from) perDay.set(date, (perDay.get(date) ?? 0) + g.actual);
    if (date === today) todaySeconds += g.actual;
  }

  const exercises = await loadExercises([...per.keys()]);
  const days: { date: string; seconds: number }[] = [];
  for (let d = from; d <= today; d = addDays(d, 1)) days.push({ date: d, seconds: perDay.get(d) ?? 0 });

  return {
    summary: {
      totalSeconds: all.totalSeconds,
      sessions: all.sessions,
      goalsAchieved: all.achieved,
      averageSeconds: all.sessions ? Math.round(all.totalSeconds / all.sessions) : 0,
      bestSeconds: all.bestSeconds,
      countedSeconds: all.countedSeconds,
      extraSeconds: all.extraSeconds,
      extraSessions: all.extraSessions,
      todaySeconds,
    },
    exercises: exercises
      .map((e) => {
        const a = per.get(e.id)!;
        return {
          exerciseId: e.id,
          name: e.name,
          icon: e.icon,
          status: e.status,
          currentTargetSeconds: e.currentTargetSeconds,
          sessions: a.sessions,
          totalSeconds: a.totalSeconds,
          averageSeconds: Math.round(a.totalSeconds / a.sessions),
          bestSeconds: a.bestSeconds,
          goalsAchieved: a.achieved,
          countedSeconds: a.countedSeconds,
          extraSeconds: a.extraSeconds,
          extraSessions: a.extraSessions,
          lastPracticed: a.lastDate,
        };
      })
      .sort((x, y) => y.totalSeconds - x.totalSeconds),
    range,
    from,
    to: today,
    days,
    totals: { seconds: days.reduce((s, d) => s + d.seconds, 0), activeDays: days.filter((d) => d.seconds > 0).length },
  };
}
