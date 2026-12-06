import { MAX_DURATION_SECONDS } from './duration';

/*
 * The timer of a timed workout. Time is always measured from the moment Start was pressed (a timestamp), never
 * by counting ticks, so a throttled tab, a locked phone or a reload cannot make it drift. The running timer is
 * kept in localStorage, per account, until its session is saved: a reload or a closed app finds it again.
 *
 * The page cannot run while the app is closed or the phone is locked. When it comes back after a long absence
 * the timer is "interrupted" and the user decides which time counts; it is never started or saved on its own.
 *
 * The goal is the day's, not the session's: time already done today (`priorSeconds`) is taken off the countdown.
 * When it already covers the goal, the session is extra time: no countdown, the clock simply counts up.
 */

export interface ActiveTimer {
  /** Also the session's id: saving the same timer twice stores one session. */
  sessionId: string;
  exerciseId: string;
  exerciseName: string;
  /** The workout day, fixed at Start (a session that runs past midnight stays on the day it began). */
  date: string;
  targetSeconds: number;
  /** Time already done today on this exercise when Start was pressed (absent in timers saved by older versions). */
  priorSeconds?: number;
  startedAt: string;
  /** Last time the page was open and running: how far the time can be vouched for. */
  lastSeenAt: string;
  /** Set when Finish is pressed, so a retried save sends exactly the same session. */
  completedAt?: string;
  durationSeconds?: number;
}

/** Away longer than this (app closed, phone locked, tab asleep) and the user is asked what to count. */
export const INTERRUPT_AFTER_MS = 15 * 60_000;
/** The device clock may be corrected by a few seconds; more than this backwards means it was changed. */
const CLOCK_SLACK_MS = 60_000;

const key = (userId: string) => `wt-timer-${userId}`;

export function loadTimer(userId: string): ActiveTimer | null {
  try {
    const raw = localStorage.getItem(key(userId));
    if (!raw) return null;
    const t = JSON.parse(raw) as ActiveTimer;
    const ok =
      typeof t?.sessionId === 'string' &&
      typeof t.exerciseId === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(t.date) &&
      Number.isInteger(t.targetSeconds) &&
      t.targetSeconds > 0 &&
      !Number.isNaN(Date.parse(t.startedAt)) &&
      !Number.isNaN(Date.parse(t.lastSeenAt));
    if (!ok) return null;
    if (t.priorSeconds !== undefined && !(Number.isInteger(t.priorSeconds) && t.priorSeconds >= 0)) delete t.priorSeconds;
    return t;
  } catch {
    return null;
  }
}

export function saveTimer(userId: string, t: ActiveTimer) {
  try {
    localStorage.setItem(key(userId), JSON.stringify(t));
    notify();
    return true;
  } catch {
    return false;
  }
}

export function clearTimer(userId: string) {
  try {
    localStorage.removeItem(key(userId));
  } catch {
    /* nothing stored */
  }
  notify();
}

/** Lets every view of the timer (dashboard banner, dialog) follow a change made by another. */
const listeners = new Set<() => void>();
function notify() {
  for (const l of listeners) l();
}
export function onTimerChange(fn: () => void) {
  listeners.add(fn);
  // Another tab of the app started or finished a timer.
  const storage = (e: StorageEvent) => e.key?.startsWith('wt-timer-') && fn();
  window.addEventListener('storage', storage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('storage', storage);
  };
}

/** countdown: toward the day's goal; overtime: past it; extra: the goal was met before Start, counting up. */
export type TimerPhase = 'countdown' | 'overtime' | 'extra' | 'interrupted';

export interface TimerReading {
  phase: TimerPhase;
  /** Whole seconds since Start (frozen once Finish was pressed). */
  elapsed: number;
  /** Seconds the page itself was there for: the safe choice after an interruption. */
  seenElapsed: number;
  /** Countdown: time left; overtime: time beyond the goal; extra: the session's time. */
  display: number;
  /** 0..1 of the day's goal, time done before this session included. */
  fraction: number;
  /** What this session still had to do toward the day's goal when it started (0: all of it is extra). */
  needed: number;
  /** Why the timer is interrupted. */
  reason?: 'away' | 'clock' | 'too-long';
}

export function readTimer(t: ActiveTimer, now = Date.now()): TimerReading {
  const start = Date.parse(t.startedAt);
  const seen = Date.parse(t.lastSeenAt);
  const seenElapsed = Math.min(MAX_DURATION_SECONDS, Math.max(0, Math.floor((seen - start) / 1000)));
  const prior = t.priorSeconds ?? 0;
  if (t.durationSeconds !== undefined) {
    const elapsed = t.durationSeconds;
    return shape(elapsed, t.targetSeconds, null, seenElapsed, prior);
  }
  let reason: TimerReading['reason'];
  if (now < start - CLOCK_SLACK_MS || now < seen - CLOCK_SLACK_MS) reason = 'clock';
  else if (now - start > MAX_DURATION_SECONDS * 1000) reason = 'too-long';
  else if (now - seen > INTERRUPT_AFTER_MS) reason = 'away';
  const elapsed = Math.max(0, Math.floor((now - start) / 1000));
  if (reason) return { ...shape(reason === 'away' ? elapsed : seenElapsed, t.targetSeconds, 'interrupted', seenElapsed, prior), reason };
  return shape(elapsed, t.targetSeconds, null, seenElapsed, prior);
}

function shape(elapsed: number, target: number, fixed: TimerPhase | null, seenElapsed: number, prior: number): TimerReading {
  const needed = Math.max(target - prior, 0);
  const phase = fixed ?? (needed === 0 ? 'extra' : elapsed >= needed ? 'overtime' : 'countdown');
  return {
    phase,
    elapsed,
    seenElapsed,
    display: needed === 0 ? elapsed : elapsed >= needed ? elapsed - needed : needed - elapsed,
    fraction: Math.min(1, (prior + elapsed) / target),
    needed,
  };
}
