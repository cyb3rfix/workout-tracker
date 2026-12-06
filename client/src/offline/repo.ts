import { api, ApiError } from '../api/client';
import type { Dashboard, ExercisesOnDay, ExerciseStat, HistoryItem, LogEntry, Paginated, Range, SessionEntry, Summary, Timeline, TimedSession, TimedStats } from '../api/types';
import {
  localDashboard,
  localExercisesOn,
  localExerciseStats,
  localHistory,
  localLogs,
  localSessions,
  localSummary,
  localTimedStats,
  localTimeline,
} from './queries';
import { goalProgress, goalTotals } from '../lib/progress';
import { dayProblem, exercisesOn } from './rules';
import { LocalError, type LocalStore } from './store';
import type { SyncEngine } from './sync';
import type { UpdatePayload } from './types';

/*
 * What the pages call instead of the REST API for their own data. Once this device holds a complete copy
 * (after the first download), reads are answered locally and writes go to the queue — the same answers,
 * online or not. Before that (first sign-in still downloading) it falls back to the API.
 *
 * Writes are checked here with the server's rules first, so the user gets the same message offline as
 * online; the server checks them again when they sync, and its answer wins.
 */

let active: { store: LocalStore; engine: SyncEngine } | null = null;

export function setActive(next: { store: LocalStore; engine: SyncEngine } | null) {
  active = next;
  if (next) settleExpected();
}

/*
 * Opening the account's copy takes a few milliseconds, but pages ask for their data on first render,
 * before it is open. Asking the server instead would hang when the server is off or out of reach, so
 * reads made while the copy is on its way wait for it (bounded, so a storage problem can never hang them).
 */
const OPEN_WAIT_MS = 3_000;
let expected: { userId: string; ready: Promise<void>; settle: () => void } | null = null;

function settleExpected() {
  expected?.settle();
}

/** The signed-in account whose copy is (about to be) opened; null when none will be. Idempotent. */
export function expectLocal(userId: string | null) {
  if (expected?.userId === userId) return;
  settleExpected();
  expected = null;
  if (!userId) return;
  let settle!: () => void;
  const ready = new Promise<void>((resolve) => (settle = resolve));
  expected = { userId, ready, settle };
}

/** No copy will open for this account (storage unavailable): stop waiting for it. */
export const localUnavailable = settleExpected;

const local = () => (active && active.store.meta.bootstrapComplete ? active : null);

async function ready() {
  const wait = expected;
  if (wait && active?.store.userId !== wait.userId) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([wait.ready, new Promise<void>((r) => (timer = setTimeout(r, OPEN_WAIT_MS)))]);
    clearTimeout(timer);
  }
  return local();
}

/** True when the last check found the server unreachable: a save now waits on this device. */
export const savedOffline = () => !!local() && active?.engine.state.online === false;

function invalid(code: string, message: string): never {
  throw new ApiError(400, code, message);
}

function checkReps(reps: number | undefined) {
  if (reps === undefined) return;
  if (!Number.isInteger(reps) || reps <= 0) invalid('VALIDATION_ERROR', 'Reps must be a whole number greater than zero');
  if (reps > 10_000) invalid('VALIDATION_ERROR', 'Reps must be at most 10,000 per entry');
}

const cleanNote = (note: string | null | undefined) => (note === undefined ? undefined : note?.trim() || null);

function checkNote(note: string | null | undefined) {
  if (note && note.length > 280) invalid('VALIDATION_ERROR', 'Note must be at most 280 characters');
}

function checkLoggable(store: LocalStore, exerciseId: string, date: string) {
  const problem = dayProblem(store.user, date);
  if (problem === 'DATE_IN_FUTURE') invalid(problem, 'You cannot log a workout for a future day');
  if (problem === 'DATE_BEFORE_ACCOUNT') invalid(problem, 'You cannot log a workout before your account was created');
  const available = exercisesOn([...store.exercises.values()], store.user.timezone, store.today, date);
  const found = available.find((a) => a.exercise.id === exerciseId);
  if (!found) invalid('EXERCISE_UNAVAILABLE', 'This exercise was not available on that day');
  return found;
}

/** A finished timed session, as the user may hand it to the server (server: sessionPayloadSchema). */
export interface FinishedSession {
  id: string;
  exerciseId: string;
  date: string;
  targetSeconds: number;
  durationSeconds: number;
  startedAt: string;
  completedAt: string;
}

function checkSession(s: FinishedSession) {
  const whole = (n: number) => Number.isInteger(n) && n > 0 && n <= 86_400;
  if (!whole(s.targetSeconds) || !whole(s.durationSeconds)) invalid('VALIDATION_ERROR', 'Duration must be between 1 second and 24 hours');
  if (Date.parse(s.completedAt) < Date.parse(s.startedAt)) invalid('VALIDATION_ERROR', 'A session cannot end before it starts');
}

async function wrapLocal<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof LocalError) throw new ApiError(err.code === 'NOT_FOUND' ? 404 : 400, err.code, err.message);
    // StorageError (full / unavailable): surfaced with its code so the UI can explain it.
    if (err instanceof Error && 'code' in err) throw new ApiError(507, String((err as { code: unknown }).code), err.message);
    throw err;
  }
}

/**
 * A server still running the version before daily goals sends no `goal` / `summary.reps|time`: they are worked
 * out here from the day's entries with the same function, so a newer page never meets a missing field.
 */
function withGoals(d: Dashboard): Dashboard {
  if (d.exercises.every((e) => e.goal) && d.summary.reps && d.summary.time) return d;
  const exercises = d.exercises.map((e) => {
    if (e.goal) return e;
    const timed = e.goalType === 'DURATION';
    const { entries: _entries, ...goal } = goalProgress(
      timed ? (e.targetSeconds ?? 0) : e.dailyTarget,
      timed ? (e.sessions ?? []).map((x) => x.durationSeconds) : e.logs.map((l) => l.reps),
    );
    return { ...e, goal };
  });
  const of = (timed: boolean) => goalTotals(exercises.filter((e) => (e.goalType === 'DURATION') === timed).map((e) => e.goal));
  return { ...d, exercises, summary: { ...d.summary, reps: d.summary.reps ?? of(false), time: d.summary.time ?? of(true) } };
}

export const repo = {
  dashboard: async (): Promise<Dashboard> => {
    const a = await ready();
    return a ? localDashboard(a.store) : withGoals(await api.get<Dashboard>('/dashboard'));
  },
  summary: async (): Promise<Summary> => {
    const a = await ready();
    return a ? localSummary(a.store) : api.get<Summary>('/stats/summary');
  },
  exerciseStats: async (): Promise<ExerciseStat[]> => {
    const a = await ready();
    return a ? localExerciseStats(a.store) : api.get<{ items: ExerciseStat[] }>('/stats/exercises').then((r) => r.items);
  },
  timeline: async (range: Range): Promise<Timeline> => {
    const a = await ready();
    return a ? localTimeline(a.store, range) : api.get<Timeline>(`/stats/timeline?range=${range}`);
  },
  history: async (page: number, pageSize: number): Promise<Paginated<HistoryItem>> => {
    const a = await ready();
    return a ? localHistory(a.store, page, pageSize) : api.get(`/stats/history?page=${page}&pageSize=${pageSize}`);
  },
  logs: async (page: number, pageSize: number): Promise<Paginated<LogEntry>> => {
    const a = await ready();
    return a ? localLogs(a.store, page, pageSize) : api.get(`/logs?page=${page}&pageSize=${pageSize}`);
  },
  exercisesOn: async (date: string): Promise<ExercisesOnDay> => {
    const a = await ready();
    return a ? localExercisesOn(a.store, date) : api.get(`/logs/exercises?date=${date}`);
  },

  createLog: async (input: { exerciseId: string; reps: number; note?: string | null; date?: string; clientRequestId: string }) => {
    const a = await ready();
    if (!a) return api.post('/logs', input);
    const date = input.date ?? a.store.today;
    const note = cleanNote(input.note) ?? null;
    checkReps(input.reps);
    checkNote(note);
    checkLoggable(a.store, input.exerciseId, date);
    const log = await wrapLocal(() => a.store.createLog({ exerciseId: input.exerciseId, date, reps: input.reps, note }));
    a.engine.localChange();
    return log;
  },

  updateLog: async (id: string, change: UpdatePayload) => {
    const a = await ready();
    if (!a) return api.patch(`/logs/${id}`, change);
    const current = a.store.view().get(id);
    if (!current) throw new ApiError(404, 'NOT_FOUND', 'Log not found');
    const clean: UpdatePayload = { ...change, note: cleanNote(change.note) };
    checkReps(clean.reps);
    checkNote(clean.note);
    if (clean.date !== undefined || clean.exerciseId !== undefined) {
      checkLoggable(a.store, clean.exerciseId ?? current.exerciseId, clean.date ?? current.date);
    }
    const log = await wrapLocal(() => a.store.updateLog(id, clean));
    a.engine.localChange();
    return log;
  },

  timedStats: async (range: Range): Promise<TimedStats> => {
    const a = await ready();
    return a ? localTimedStats(a.store, range) : api.get<TimedStats>(`/stats/timed?range=${range}`);
  },
  sessions: async (page: number, pageSize: number): Promise<Paginated<SessionEntry>> => {
    const a = await ready();
    return a ? localSessions(a.store, page, pageSize) : api.get(`/sessions?page=${page}&pageSize=${pageSize}`);
  },

  /**
   * Saves a finished session. On this device first (then synced), or straight to the server before the
   * first download finished. Saving the same id again returns the saved session, never a second one.
   */
  createSession: async (s: FinishedSession): Promise<TimedSession> => {
    checkSession(s);
    const a = await ready();
    if (!a) return api.post<{ session: TimedSession }>('/sessions', s).then((r) => r.session);
    const { id, ...payload } = s;
    if (!a.store.sessionView().has(id)) {
      const found = checkLoggable(a.store, s.exerciseId, s.date);
      // Kept even if the exercise switched to repetitions while the timer ran: unsynced work is never dropped,
      // and the server decides. Only an exercise that was never timed is refused, as on the server.
      if (!found.durationTargets.length && !found.exercise.targetHistory.some((h) => h.goalType === 'DURATION') && found.exercise.goalType !== 'DURATION') {
        invalid('GOAL_TYPE_MISMATCH', 'This exercise is counted in repetitions, not time');
      }
    }
    const session = await wrapLocal(() => a.store.createSession(id, payload));
    a.engine.localChange();
    return session;
  },

  deleteSession: async (id: string) => {
    const a = await ready();
    if (!a) return api.delete(`/sessions/${id}`);
    await wrapLocal(() => a.store.deleteSession(id));
    a.engine.localChange();
  },

  deleteLog: async (id: string) => {
    const a = await ready();
    if (!a) return api.delete(`/logs/${id}`);
    await wrapLocal(() => a.store.deleteLog(id));
    a.engine.localChange();
  },
};
