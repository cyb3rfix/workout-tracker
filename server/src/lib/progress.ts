/*
 * Daily goal arithmetic, shared word for word by the server (server/src/lib/progress.ts) and the app
 * (client/src/lib/progress.ts); a test keeps the two files identical. Pure functions, no I/O.
 *
 * Every exercise has its own goal, counted in its own unit (repetitions or seconds). For one exercise on one day:
 *   Required  = the goal
 *   Actual    = everything recorded that day (all entries or sessions added together)
 *   Counted   = min(Actual, Required)      the part that went toward the goal
 *   Extra     = max(Actual − Required, 0)  the part done after the goal was met
 *   Remaining = max(Required − Actual, 0)
 *   Completed = Actual ≥ Required
 * Day totals add these per-exercise values, one unit at a time. Extra work on one exercise is never moved to
 * another: totals are built from per-exercise Counted/Extra/Remaining, never from the summed Actual.
 * Entries are split in the order they were done: the ones that start after the goal was met are extra entries.
 */

export type GoalState = 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED' | 'EXTRA';

/** How one entry (a set of reps, or a timed session) divides between the goal and extra work. */
export interface EntrySplit {
  counted: number;
  extra: number;
  /** Started after the day's goal had already been met: all of it is extra. */
  extraEntry: boolean;
}

export interface GoalProgress {
  required: number;
  actual: number;
  counted: number;
  extra: number;
  remaining: number;
  completed: boolean;
  /** NOT_STARTED (nothing recorded), IN_PROGRESS, COMPLETED (goal met exactly), EXTRA (goal met and more). */
  state: GoalState;
}

const whole = (n: number) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

/** Progress of one exercise on one day, from its goal and the amounts recorded, in the order they were done. */
export function goalProgress(required: number, amounts: readonly number[]): GoalProgress & { entries: EntrySplit[] } {
  const goal = whole(required);
  let done = 0;
  const entries = amounts.map((raw) => {
    const amount = whole(raw);
    const before = done;
    done += amount;
    const counted = Math.max(0, Math.min(amount, goal - before));
    // A goal of 0 never has extra work: nothing was asked, nothing is "beyond" it.
    return { counted, extra: goal ? amount - counted : 0, extraEntry: goal > 0 && before >= goal };
  });
  const counted = Math.min(done, goal);
  const extra = goal ? Math.max(done - goal, 0) : 0;
  const completed = goal > 0 && done >= goal;
  return {
    required: goal,
    actual: done,
    counted,
    extra,
    remaining: Math.max(goal - done, 0),
    completed,
    state: completed ? (extra > 0 ? 'EXTRA' : 'COMPLETED') : done > 0 ? 'IN_PROGRESS' : 'NOT_STARTED',
    entries,
  };
}

export interface GoalTotals {
  required: number;
  actual: number;
  counted: number;
  extra: number;
  remaining: number;
  /** Exercises of this unit, and how many of them met their own goal. */
  exercises: number;
  completed: number;
}

/** Day totals of exercises counted in one unit: per-exercise values added, so nothing moves between exercises. */
export function goalTotals(items: readonly GoalProgress[]): GoalTotals {
  const t: GoalTotals = { required: 0, actual: 0, counted: 0, extra: 0, remaining: 0, exercises: items.length, completed: 0 };
  for (const g of items) {
    t.required += g.required;
    t.actual += g.actual;
    t.counted += g.counted;
    t.extra += g.extra;
    t.remaining += g.remaining;
    if (g.completed) t.completed++;
  }
  return t;
}

/**
 * The time goal of a timed exercise on a day. Today follows the exercise's current goal (like repetitions'
 * snapshot); otherwise the goal frozen with that day's last session, so a later edit never rewrites a past day.
 */
export function timedDayTarget(sessions: readonly { startedAt: string; targetSeconds: number }[], live: number | null): number {
  if (live) return live;
  let last: { startedAt: string; targetSeconds: number } | undefined;
  for (const x of sessions) if (!last || x.startedAt >= last.startedAt) last = x;
  return last?.targetSeconds ?? 0;
}
