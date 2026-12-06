/**
 * The server's day and availability rules, ported to run on the device (server/src/lib/dates.ts and
 * server/src/services/logs.ts). They decide what the app shows and accepts while offline; the server
 * checks everything again when the entry is synced, and its answer wins.
 */
import type { GoalType } from '../api/types';
import type { GoalRow, LocalExercise } from './types';

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The calendar day of `instant` in `timezone`, as YYYY-MM-DD. */
export function dayInTimezone(timezone: string, instant: Date | string | number = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: isValidTimezone(timezone) ? timezone : 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(instant));
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetweenInclusive(from: string, to: string): number {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Math.max(0, Math.round(ms / 86_400_000) + 1);
}

export const round1 = (n: number) => Math.round(n * 10) / 10;

export interface DayUser {
  timezone: string;
  createdAt: string;
}

export const loggableDays = (user: DayUser) => ({ from: dayInTimezone(user.timezone, user.createdAt), to: dayInTimezone(user.timezone) });

/** null when the day can be logged, else the server's error code. */
export function dayProblem(user: DayUser, day: string): 'DATE_IN_FUTURE' | 'DATE_BEFORE_ACCOUNT' | null {
  const { from, to } = loggableDays(user);
  if (day > to) return 'DATE_IN_FUTURE';
  if (day < from && day !== to) return 'DATE_BEFORE_ACCOUNT';
  return null;
}

function activeOn(history: LocalExercise['statusHistory'], timezone: string, day: string): boolean {
  let inEffect = history[0]?.status;
  const changedThatDay: string[] = [];
  for (const h of history) {
    const d = dayInTimezone(timezone, h.changedAt);
    if (d < day) inEffect = h.status;
    else if (d === day) changedThatDay.push(h.status);
  }
  return inEffect === 'ACTIVE' || changedThatDay.includes('ACTIVE');
}

export function targetOn(history: LocalExercise['targetHistory'], timezone: string, day: string, fallback: number): number {
  let target = history[0]?.dailyTarget ?? fallback;
  for (const h of history) if (dayInTimezone(timezone, h.changedAt) <= day) target = h.dailyTarget;
  return target;
}

/**
 * The goal of an exercise on `day` (server: goalOn). `types` holds every goal type that applied at some
 * point that day and `durations` every time goal, so a session timed just before an admin change still fits.
 */
export function goalOn(history: GoalRow[], timezone: string, day: string, fallback: Omit<GoalRow, 'changedAt'>) {
  let goal: Omit<GoalRow, 'changedAt'> = history[0] ?? fallback;
  for (const h of history) if (dayInTimezone(timezone, h.changedAt) < day) goal = h;
  const kind = (g: Omit<GoalRow, 'changedAt'>): GoalType => g.goalType ?? 'REPS';
  const types = new Set<GoalType>([kind(goal)]);
  const durations = kind(goal) === 'DURATION' && goal.targetSeconds ? [goal.targetSeconds] : [];
  for (const h of history) {
    if (dayInTimezone(timezone, h.changedAt) !== day) continue;
    goal = h;
    types.add(kind(h));
    if (kind(h) === 'DURATION' && h.targetSeconds) durations.push(h.targetSeconds);
  }
  return { goal, types, durations };
}

export const goalTypeOf = (e: Pick<LocalExercise, 'goalType'>): GoalType => e.goalType ?? 'REPS';

const byPublished = (a: LocalExercise, b: LocalExercise) => a.publishedAt.localeCompare(b.publishedAt);

/** Exercises the user must do today: active, not deleted, already available. */
export const activeToday = (exercises: LocalExercise[], today: string) =>
  exercises.filter((e) => e.status === 'ACTIVE' && !e.deletedAt && e.availableFrom <= today).sort(byPublished);

/** The exercises that could be logged on `day`, each with the target in force then (server: exercisesOn). */
export function exercisesOn(exercises: LocalExercise[], timezone: string, today: string, day: string) {
  if (day === today) {
    return activeToday(exercises, today).map((e) => {
      const { types, durations } = goalOn(e.targetHistory, timezone, day, e);
      types.add(goalTypeOf(e));
      return { exercise: e, target: e.dailyTarget, goalTypes: [...types], durationTargets: durations };
    });
  }
  return exercises
    .filter((e) => e.availableFrom <= day && activeOn(e.statusHistory, timezone, day))
    .sort(byPublished)
    .map((e) => {
      const { types, durations } = goalOn(e.targetHistory, timezone, day, e);
      return { exercise: e, target: targetOn(e.targetHistory, timezone, day, e.dailyTarget), goalTypes: [...types], durationTargets: durations };
    });
}
