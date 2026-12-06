/**
 * The server's read endpoints, answered from the data on this device. Each function mirrors one server
 * function line for line (stats.ts, logs.ts), so online and offline numbers agree once everything is
 * synced. Days are the workout day (`date`), never the moment an entry was synced.
 */
import type {
  Dashboard,
  DashboardExercise,
  ExercisesOnDay,
  ExerciseStat,
  HistoryItem,
  LogEntry,
  Paginated,
  Range,
  SessionEntry,
  Summary,
  Timeline,
  TimedSession,
  TimedStats,
} from '../api/types';
import { activeToday, addDays, daysBetweenInclusive, exercisesOn, goalTypeOf, loggableDays, round1, targetOn } from './rules';
import type { LocalStore } from './store';
import type { LocalLog, LocalSession } from './types';
import { goalProgress, goalTotals, timedDayTarget, type GoalProgress } from '../lib/progress';

const sessionItem = (x: LocalSession): TimedSession => ({ ...x });

/** Server: durationProgress. Every session of the day is added up against the exercise's own goal. */
export function durationProgress(sessions: { durationSeconds: number }[], targetSeconds: number) {
  const g = goalProgress(targetSeconds, sessions.map((x) => x.durationSeconds));
  return { ...g, progress: g.required ? Math.round((g.actual / g.required) * 100) : 0, best: sessions.reduce((m, x) => Math.max(m, x.durationSeconds), 0) };
}

const legacyStatus = (g: GoalProgress): DashboardExercise['status'] => (g.completed ? 'COMPLETED' : g.actual > 0 ? 'IN_PROGRESS' : 'NOT_STARTED');
const goalOf = ({ entries: _e, ...g }: GoalProgress & { entries: unknown }): GoalProgress => g;
type Split = ReturnType<typeof goalProgress>['entries'][number];

interface DayExerciseRow {
  date: string;
  exerciseId: string;
  reps: number;
  logs: number;
}

function dayExerciseTotals(logs: Iterable<LocalLog>, today: string, from?: string): DayExerciseRow[] {
  const map = new Map<string, DayExerciseRow>();
  for (const l of logs) {
    if (l.date > today || (from && l.date < from)) continue;
    const key = `${l.date}|${l.exerciseId}`;
    const row = map.get(key) ?? { date: l.date, exerciseId: l.exerciseId, reps: 0, logs: 0 };
    row.reps += l.reps;
    row.logs += 1;
    map.set(key, row);
  }
  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * The target that applied to an (exercise, day): the server's frozen snapshot. An entry made on this
 * device has no snapshot until it syncs; it gets the target the server will freeze for it.
 */
function targetResolver(store: LocalStore, today: string) {
  const tz = store.user.timezone;
  return (exerciseId: string, date: string): number | null => {
    const snap = store.snapshot(exerciseId, date);
    if (snap !== undefined) return snap;
    const e = store.exercises.get(exerciseId);
    if (!e) return null;
    return date === today ? e.dailyTarget : targetOn(e.targetHistory, tz, date, e.dailyTarget);
  };
}

const paginate = <T>(all: T[], page: number, pageSize: number): Paginated<T> => ({
  items: all.slice((page - 1) * pageSize, page * pageSize),
  page,
  pageSize,
  total: all.length,
  totalPages: Math.max(1, Math.ceil(all.length / pageSize)),
});

export function localDashboard(store: LocalStore): Dashboard {
  const today = store.today;
  const todays = [...store.view().values()].filter((l) => l.date === today).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const todaysSessions = [...store.sessionView().values()].filter((x) => x.date === today).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const items: DashboardExercise[] = activeToday([...store.exercises.values()], today).map((e) => {
    if (goalTypeOf(e) === 'DURATION' && e.targetSeconds) {
      const own = todaysSessions.filter((x) => x.exerciseId === e.id);
      const g = durationProgress(own, e.targetSeconds);
      return {
        id: e.id,
        name: e.name,
        description: e.description,
        icon: e.icon,
        goalType: 'DURATION',
        dailyTarget: e.dailyTarget,
        targetSeconds: e.targetSeconds,
        completed: 0,
        remaining: 0,
        progress: g.progress,
        status: legacyStatus(g),
        goal: goalOf(g),
        logs: [],
        bestSeconds: g.best,
        secondsDone: g.actual,
        sessions: own.map((x, i) => ({ ...sessionItem(x), split: g.entries[i] })),
      };
    }
    const exLogs = todays.filter((l) => l.exerciseId === e.id);
    const g = goalProgress(e.dailyTarget, exLogs.map((l) => l.reps));
    return {
      id: e.id,
      name: e.name,
      description: e.description,
      icon: e.icon,
      goalType: 'REPS',
      dailyTarget: e.dailyTarget,
      completed: g.actual,
      remaining: g.remaining,
      progress: Math.round((g.actual / e.dailyTarget) * 100),
      status: legacyStatus(g),
      goal: goalOf(g),
      logs: exLogs.map((l, i) => ({ id: l.id, reps: l.reps, note: l.note, createdAt: l.createdAt, updatedAt: l.updatedAt, pending: l.pending, conflict: l.conflict, split: g.entries[i] })),
    };
  });
  // Repetitions and time are never added together (server: getDashboard).
  const reps = items.filter((i) => i.goalType === 'REPS');
  const timed = items.filter((i) => i.goalType === 'DURATION');
  const repTotals = goalTotals(reps.map((i) => i.goal));
  const timeTotals = goalTotals(timed.map((i) => i.goal));
  const repShare = repTotals.required ? repTotals.counted / repTotals.required : 0;
  const timedShare = timed.reduce((s, i) => s + i.goal.counted / i.goal.required, 0);
  const parts = reps.length + timed.length;
  return {
    date: today,
    loggableFrom: loggableDays(store.user).from,
    exercises: items,
    summary: {
      exercises: items.length,
      completedExercises: items.filter((i) => i.goal.completed).length,
      repsToday: repTotals.actual,
      secondsToday: timeTotals.actual,
      overallProgress: parts ? Math.round(((repShare * reps.length + timedShare) / parts) * 100) : 0,
      reps: repTotals,
      time: timeTotals,
    },
  };
}

export function localSummary(store: LocalStore): Summary {
  const today = store.today;
  const rows = dayExerciseTotals(store.view().values(), today);
  const resolveTarget = targetResolver(store, today);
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

  let bestStreak = 0;
  let run = 0;
  let prev: string | null = null;
  for (const d of days) {
    run = prev && addDays(prev, 1) === d ? run + 1 : 1;
    bestStreak = Math.max(bestStreak, run);
    prev = d;
  }
  let currentStreak = 0;
  if (lastActiveDay && (lastActiveDay === today || lastActiveDay === addDays(today, -1))) {
    let cursor = lastActiveDay;
    while (perDay.has(cursor)) {
      currentStreak++;
      cursor = addDays(cursor, -1);
    }
  }
  let bestDay: { date: string; reps: number } | null = null;
  for (const date of days) {
    const reps = perDay.get(date)!;
    if (!bestDay || reps >= bestDay.reps) bestDay = { date, reps };
  }
  return {
    today,
    accountCreatedAt: store.user.createdAt,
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

export function localExerciseStats(store: LocalStore): ExerciseStat[] {
  const today = store.today;
  const rows = dayExerciseTotals(store.view().values(), today);
  const resolveTarget = targetResolver(store, today);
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
  const out: ExerciseStat[] = [];
  for (const [id, a] of agg) {
    const e = store.exercises.get(id);
    if (!e) continue; // the server leaves out exercises it no longer has, too
    out.push({
      exerciseId: id,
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
    });
  }
  return out.sort((x, y) => y.totalReps - x.totalReps);
}

export function localHistory(store: LocalStore, page: number, pageSize: number): Paginated<HistoryItem> {
  const today = store.today;
  const resolveTarget = targetResolver(store, today);
  const rows = dayExerciseTotals(store.view().values(), today).sort((a, b) => b.date.localeCompare(a.date) || b.reps - a.reps);
  const result = paginate(rows, page, pageSize);
  return {
    ...result,
    items: result.items.map((i) => {
      const target = resolveTarget(i.exerciseId, i.date);
      const ex = store.exercises.get(i.exerciseId);
      return {
        date: i.date,
        exerciseId: i.exerciseId,
        exerciseName: ex?.name ?? '—',
        icon: ex?.icon ?? 'dumbbell',
        reps: i.reps,
        logs: i.logs,
        target,
        completed: target !== null && i.reps >= target,
        extra: target !== null ? goalProgress(target, [i.reps]).extra : 0,
      };
    }),
  };
}

const RANGE_DAYS = { '7d': 7, '30d': 30, '90d': 90, '365d': 365 } as const;

export function localTimeline(store: LocalStore, range: Range): Timeline {
  const today = store.today;
  const logs = [...store.view().values()];
  let from: string;
  if (range === 'all') {
    from = logs.reduce<string | null>((m, l) => (m === null || l.date < m ? l.date : m), null) ?? today;
    const cap = addDays(today, -(3 * 365 - 1));
    if (from < cap) from = cap;
  } else {
    from = addDays(today, -(RANGE_DAYS[range] - 1));
  }
  const rows = dayExerciseTotals(logs, today, from);
  const ids = [...new Set(rows.map((r) => r.exerciseId))];
  const byDay = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const day = byDay.get(r.date) ?? {};
    day[r.exerciseId] = r.reps;
    byDay.set(r.date, day);
  }
  const days: Timeline['days'] = [];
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
    exercises: ids.flatMap((id) => {
      const e = store.exercises.get(id);
      return e ? [{ id, name: e.name }] : [];
    }),
    days,
    totals: {
      reps: total,
      activeDays,
      dailyAverage: days.length ? round1(total / days.length) : 0,
      activeDayAverage: activeDays ? round1(total / activeDays) : 0,
    },
  };
}

/** Server: logSplits. Each log's share of its day's goal, in the order the day's logs were entered. */
function logSplits(store: LocalStore, logs: LocalLog[]) {
  const resolveTarget = targetResolver(store, store.today);
  const groups = new Map<string, LocalLog[]>();
  for (const l of [...logs].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const k = `${l.exerciseId}|${l.date}`;
    groups.set(k, [...(groups.get(k) ?? []), l]);
  }
  const out = new Map<string, Split>();
  for (const own of groups.values()) {
    const target = own[0].date <= store.today ? resolveTarget(own[0].exerciseId, own[0].date) : null;
    if (target === null) continue;
    goalProgress(target, own.map((l) => l.reps)).entries.forEach((split, i) => out.set(own[i].id, split));
  }
  return out;
}

export function localLogs(store: LocalStore, page: number, pageSize: number): Paginated<LogEntry> {
  const all = [...store.view().values()].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  const result = paginate(all, page, pageSize);
  const splits = logSplits(store, all);
  return {
    ...result,
    items: result.items.map((l) => {
      const e = store.exercises.get(l.exerciseId);
      return {
        id: l.id,
        date: l.date,
        exerciseId: l.exerciseId,
        exerciseName: e?.name ?? '—',
        icon: e?.icon ?? 'dumbbell',
        reps: l.reps,
        note: l.note,
        entryType: l.entryType,
        createdAt: l.createdAt,
        updatedAt: l.updatedAt,
        pending: l.pending,
        conflict: l.conflict,
        split: splits.get(l.id) ?? null,
      };
    }),
  };
}

export function localExercisesOn(store: LocalStore, date: string): ExercisesOnDay {
  const range = loggableDays(store.user);
  const inRange = date >= range.from && date <= range.to;
  const list = inRange ? exercisesOn([...store.exercises.values()], store.user.timezone, store.today, date) : [];
  // Like the server: the "add previous workout" form lists exercises counted in repetitions that day.
  return {
    date,
    ...range,
    exercises: list
      .filter((x) => x.goalTypes.includes('REPS'))
      .map(({ exercise: e, target, goalTypes }) => ({ id: e.id, name: e.name, icon: e.icon, dailyTarget: target, goalTypes })),
  };
}

const TIMED_RANGE_DAYS = { '7d': 7, '30d': 30, '90d': 90, '365d': 365 } as const;

/** The live time goal of each timed exercise (server: getTimedStats' `liveTargets`). */
function liveTimedTargets(store: LocalStore) {
  const m = new Map<string, number | null>();
  for (const e of store.exercises.values()) if (goalTypeOf(e) === 'DURATION') m.set(e.id, e.targetSeconds ?? null);
  return m;
}

/** Sessions grouped by (day, exercise), each group in start order (server: getTimedStats). */
function sessionGroups(sessions: LocalSession[]) {
  const groups = new Map<string, LocalSession[]>();
  for (const x of [...sessions].sort((a, b) => a.date.localeCompare(b.date) || a.startedAt.localeCompare(b.startedAt))) {
    const k = `${x.date}|${x.exerciseId}`;
    groups.set(k, [...(groups.get(k) ?? []), x]);
  }
  return [...groups.values()];
}

/** Server: getTimedStats. Totals are over all time; `days` covers the range. */
export function localTimedStats(store: LocalStore, range: Range): TimedStats {
  const today = store.today;
  const sessions = [...store.sessionView().values()].filter((x) => x.date <= today).sort((a, b) => a.date.localeCompare(b.date));
  let from = range === 'all' ? (sessions[0]?.date ?? today) : addDays(today, -(TIMED_RANGE_DAYS[range] - 1));
  const cap = addDays(today, -(3 * 365 - 1));
  if (from < cap) from = cap;

  type Agg = { sessions: number; totalSeconds: number; bestSeconds: number; achieved: number; countedSeconds: number; extraSeconds: number; extraSessions: number; lastDate: string };
  const blank = (): Agg => ({ sessions: 0, totalSeconds: 0, bestSeconds: 0, achieved: 0, countedSeconds: 0, extraSeconds: 0, extraSessions: 0, lastDate: '' });
  const all = blank();
  const per = new Map<string, Agg>();
  const perDay = new Map<string, number>();
  const live = liveTimedTargets(store);
  let todaySeconds = 0;
  for (const group of sessionGroups(sessions)) {
    const { date, exerciseId } = group[0];
    const target = timedDayTarget(group, date === today ? (live.get(exerciseId) ?? null) : null);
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
  const days: TimedStats['days'] = [];
  for (let d = from; d <= today; d = addDays(d, 1)) days.push({ date: d, seconds: perDay.get(d) ?? 0 });
  const exercises: TimedStats['exercises'] = [];
  for (const [id, a] of per) {
    const e = store.exercises.get(id);
    if (!e) continue;
    exercises.push({
      exerciseId: id,
      name: e.name,
      icon: e.icon,
      status: e.deletedAt ? 'DELETED' : e.status,
      currentTargetSeconds: goalTypeOf(e) === 'DURATION' ? (e.targetSeconds ?? null) : null,
      sessions: a.sessions,
      totalSeconds: a.totalSeconds,
      averageSeconds: Math.round(a.totalSeconds / a.sessions),
      bestSeconds: a.bestSeconds,
      goalsAchieved: a.achieved,
      countedSeconds: a.countedSeconds,
      extraSeconds: a.extraSeconds,
      extraSessions: a.extraSessions,
      lastPracticed: a.lastDate,
    });
  }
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
    exercises: exercises.sort((x, y) => y.totalSeconds - x.totalSeconds),
    range,
    from,
    to: today,
    days,
    totals: { seconds: days.reduce((s, d) => s + d.seconds, 0), activeDays: days.filter((d) => d.seconds > 0).length },
  };
}

/** Server: listSessions (newest first). */
export function localSessions(store: LocalStore, page: number, pageSize: number): Paginated<SessionEntry> {
  const all = [...store.sessionView().values()].sort((a, b) => b.date.localeCompare(a.date) || b.startedAt.localeCompare(a.startedAt));
  const result = paginate(all, page, pageSize);
  // Server: sessionSplits.
  const live = liveTimedTargets(store);
  const splits = new Map<string, Split>();
  for (const group of sessionGroups(all)) {
    const { date, exerciseId } = group[0];
    const target = timedDayTarget(group, date === store.today ? (live.get(exerciseId) ?? null) : null);
    goalProgress(target, group.map((x) => x.durationSeconds)).entries.forEach((split, i) => splits.set(group[i].id, split));
  }
  return {
    ...result,
    items: result.items.map((x) => {
      const e = store.exercises.get(x.exerciseId);
      return { ...x, exerciseName: e?.name ?? '—', icon: e?.icon ?? 'timer', split: splits.get(x.id) ?? null };
    }),
  };
}
