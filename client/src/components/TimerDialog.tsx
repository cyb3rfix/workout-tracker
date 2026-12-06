import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Pause, Play, Sparkles, Trash2, Trophy } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ApiError } from '../api/client';
import type { DashboardExercise, TimedSession } from '../api/types';
import { useI18n } from '../i18n/I18nProvider';
import { useAuth } from '../lib/auth';
import { formatClock, formatDuration, formatGoalTime } from '../lib/duration';
import { goalProgress } from '../lib/progress';
import { clearTimer, loadTimer, onTimerChange, readTimer, saveTimer, type ActiveTimer, type TimerReading } from '../lib/timer';
import { uuid } from '../lib/uuid';
import { repo, savedOffline } from '../offline/repo';
import { ExtraBadge } from './DailyGoals';
import { ExerciseIcon } from './ExerciseIcon';
import { SyncBadge } from './SyncStatus';
import { useToast } from './Toast';
import { Alert, Badge, Button, ConfirmDialog, IconButton, Modal, ModalActions, cx } from './ui';

/** Everything derived from workouts is refetched after a session is saved or removed. */
export function invalidateWorkoutData(qc: ReturnType<typeof useQueryClient>) {
  return Promise.all(['dashboard', 'stats', 'logs', 'sessions'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
}

/** The signed-in user's unfinished timer, kept in step across views and tabs. */
export function useActiveTimer(): ActiveTimer | null {
  const { user } = useAuth();
  const id = user?.role === 'USER' ? user.id : null;
  const raw = useSyncExternalStore(onTimerChange, () => (id ? localStorage.getItem(`wt-timer-${id}`) : null));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return id && raw ? loadTimer(id) : null;
}

/** Re-renders every quarter second while `on`; the time shown always comes from timestamps. */
function useNow(on: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const tick = () => setNow(Date.now());
    const id = window.setInterval(tick, 250);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [on]);
  return now;
}

/** Keeps the screen on while the timer runs, where the browser allows it. Never required. */
function useWakeLock(on: boolean) {
  useEffect(() => {
    if (!on || !('wakeLock' in navigator)) return;
    let lock: { release: () => Promise<void> } | null = null;
    let stopped = false;
    const request = () => {
      if (document.visibilityState !== 'visible') return;
      (navigator as Navigator & { wakeLock: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock
        .request('screen')
        .then((l) => (stopped ? void l.release() : (lock = l)))
        .catch(() => undefined);
    };
    request();
    document.addEventListener('visibilitychange', request);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', request);
      void lock?.release().catch(() => undefined);
    };
  }, [on]);
}

type Choice = 'all' | 'seen';

/**
 * The timer of one timed exercise: Ready → Countdown → Goal achieved → Overtime → (Finish) Completed, or
 * Interrupted when the timer could not be followed. The countdown is toward the day's goal, less what was done
 * earlier today; once that goal is met, a new session is an extra session that only counts up. Nothing starts on its own, and the session is saved
 * only by Finish (or the user's choice after an interruption).
 */
export function TimerDialog({ exercise, date, onClose }: { exercise: DashboardExercise | null; date: string; onClose: () => void }) {
  return (
    <Modal open={!!exercise} onClose={onClose} title={exercise ? exercise.name : ''}>
      {exercise && <TimerBody key={exercise.id} exercise={exercise} date={date} onClose={onClose} />}
    </Modal>
  );
}

function TimerBody({ exercise, date, onClose }: { exercise: DashboardExercise; date: string; onClose: () => void }) {
  const { t, lang, errorMessage } = useI18n();
  const { user } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const active = useActiveTimer();
  const mine = active && active.exerciseId === exercise.id ? active : null;
  const other = active && !mine ? active : null;
  const [summary, setSummary] = useState<{ session: TimedSession; prior: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const target = exercise.targetSeconds ?? 0;
  const userId = user!.id;

  const running = !!mine && mine.durationSeconds === undefined;
  const now = useNow(running);
  const reading = mine ? readTimer(mine, now) : null;
  useWakeLock(running && reading?.phase !== 'interrupted');

  // The page is here and the timer is followed: remember it, so a later return knows what can be vouched for.
  const lastSaved = useRef(0);
  useEffect(() => {
    if (!mine || !running || !reading || reading.phase === 'interrupted') return;
    if (now - lastSaved.current < 5000) return;
    lastSaved.current = now;
    saveTimer(userId, { ...mine, lastSeenAt: new Date(now).toISOString() });
  }, [mine, running, reading, now, userId]);

  // Celebrate once, at the moment the goal is reached while watching.
  const [celebrate, setCelebrate] = useState(false);
  const prevPhase = useRef(reading?.phase);
  useEffect(() => {
    if (prevPhase.current === 'countdown' && reading?.phase === 'overtime') {
      setCelebrate(true);
      navigator.vibrate?.([120, 80, 120]);
    }
    prevPhase.current = reading?.phase;
  }, [reading?.phase]);

  const save = useMutation({
    mutationFn: (timer: ActiveTimer) =>
      repo.createSession({
        id: timer.sessionId,
        exerciseId: timer.exerciseId,
        date: timer.date,
        targetSeconds: timer.targetSeconds,
        durationSeconds: timer.durationSeconds!,
        startedAt: timer.startedAt,
        completedAt: timer.completedAt!,
      }),
    onSuccess: async (session) => {
      // Only now is the running timer let go: until the session is stored, it can be saved again.
      clearTimer(userId);
      // The day as it was before this session, fixed now: the refetched dashboard will include it.
      const prior = (exercise.sessions ?? []).filter((x) => x.id !== session.id).reduce((sum, x) => sum + x.durationSeconds, 0);
      setSummary({ session, prior: session.date === date ? prior : 0 });
      setError(null);
      if (savedOffline()) toast.success(t('sync.savedLocally'));
      await invalidateWorkoutData(qc);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const start = () => {
    if (active) return;
    const at = new Date().toISOString();
    setCelebrate(false);
    setSummary(null);
    saveTimer(userId, {
      sessionId: uuid(),
      exerciseId: exercise.id,
      exerciseName: exercise.name,
      date,
      targetSeconds: target,
      priorSeconds: exercise.goal?.actual ?? 0,
      startedAt: at,
      lastSeenAt: at,
    });
  };

  /** Freezes the time (so a retry sends the very same session), then saves it. */
  const finish = (choice: Choice = 'all') => {
    if (!mine || save.isPending) return;
    let timer = mine;
    if (timer.durationSeconds === undefined) {
      const r = readTimer(timer);
      const seconds = choice === 'seen' || (r.phase === 'interrupted' && r.reason !== 'away') ? r.seenElapsed : r.elapsed;
      if (seconds < 1) {
        clearTimer(userId);
        toast.success(t('timer.tooShort'));
        return;
      }
      const end = new Date(Date.parse(timer.startedAt) + seconds * 1000).toISOString();
      timer = { ...timer, durationSeconds: seconds, completedAt: end };
      saveTimer(userId, timer);
    }
    save.mutate(timer);
  };

  const discard = () => {
    clearTimer(userId);
    setDiscarding(false);
    setError(null);
  };

  if (summary) return <Summary session={summary.session} prior={summary.prior} onClose={onClose} />;

  return (
    <div className="space-y-5" data-testid="timer">
      {error && (
        <Alert>
          {error}
          {mine?.durationSeconds !== undefined && <span className="block text-xs font-normal">{t('timer.keptForRetry')}</span>}
        </Alert>
      )}
      {!mine ? (
        <Ready exercise={exercise} other={other} onStart={start} />
      ) : reading!.phase === 'interrupted' ? (
        <Interrupted reading={reading!} timer={mine} busy={save.isPending} onSave={finish} onDiscard={() => setDiscarding(true)} />
      ) : (
        <>
          <Ring reading={reading!} target={mine.targetSeconds} prior={mine.priorSeconds ?? 0} celebrate={celebrate} frozen={!running} />
          <ModalActions className="mt-2">
            <Button variant="outline" onClick={() => setDiscarding(true)} disabled={save.isPending}>
              <Trash2 className="size-4" aria-hidden />
              {t('timer.discard')}
            </Button>
            <Button onClick={() => finish()} loading={save.isPending} data-testid="timer-finish">
              <Pause className="size-4" aria-hidden />
              {mine.durationSeconds !== undefined ? t('timer.saveAgain') : t('timer.finish')}
            </Button>
          </ModalActions>
          <p className="text-center text-xs text-muted">{t('timer.keepOpen')}</p>
        </>
      )}
      {!mine && <TodaySessions exercise={exercise} />}
      <ConfirmDialog
        open={discarding}
        onClose={() => setDiscarding(false)}
        title={t('timer.discardTitle')}
        body={t('timer.discardBody', { time: formatDuration(reading?.elapsed ?? 0, lang) })}
        confirmLabel={t('timer.discard')}
        onConfirm={discard}
      />
    </div>
  );
}

function Ready({ exercise, other, onStart }: { exercise: DashboardExercise; other: ActiveTimer | null; onStart: () => void }) {
  const { t } = useI18n();
  const target = exercise.targetSeconds ?? 0;
  const done = exercise.goal?.actual ?? 0;
  const extra = !!exercise.goal?.completed;
  return (
    <div className="space-y-5" data-testid="timer-ready">
      <div className="flex items-center gap-3 rounded-[20px] bg-surface-2 p-4">
        <ExerciseIcon icon={exercise.icon} size="sm" />
        <dl className="grid min-w-0 flex-1 grid-cols-3 gap-2 text-sm">
          {(
            [
              ['goals.dailyGoal', target],
              ['timer.bestToday', done],
              ['goals.remaining', Math.max(target - done, 0)],
            ] as const
          ).map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="truncate text-muted">{t(k)}</dt>
              <dd className="num text-lg font-semibold text-ink" dir="ltr">
                {formatGoalTime(v)}
              </dd>
            </div>
          ))}
        </dl>
      </div>
      {extra && (
        <div role="status" data-testid="extra-notice" className="flex gap-3 rounded-[20px] bg-accent px-4 py-3 text-sm text-on-accent">
          <Sparkles className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="me-2 font-bold">{t('goals.extraSession')}</span>
            {t('goals.timeDoneMsg')}
          </span>
        </div>
      )}
      {other ? (
        <Alert tone="warning">{t('timer.otherRunning', { name: other.exerciseName })}</Alert>
      ) : (
        <p className="text-sm text-ink-2">{t('timer.readyHint')}</p>
      )}
      <Button size="lg" className="w-full" onClick={onStart} disabled={!!other} data-testid="timer-start">
        <Play className="size-4" aria-hidden />
        {t('timer.start')}
      </Button>
    </div>
  );
}

/**
 * Progress ring: counts down what is left of the day's goal, then shows the time beyond it. An extra session
 * (the goal was met before Start) has no countdown: the ring is full and the clock counts the session up.
 */
function Ring({ reading, target, prior, celebrate, frozen }: { reading: TimerReading; target: number; prior: number; celebrate: boolean; frozen: boolean }) {
  const { t, lang } = useI18n();
  const extraSession = reading.phase === 'extra';
  const over = reading.phase === 'overtime' || extraSession;
  return (
    <div className="flex flex-col items-center gap-4">
      <div className={cx('relative size-60 sm:size-64', celebrate && 'wt-celebrate rounded-full')}>
        <svg viewBox="0 0 120 120" className="size-full -rotate-90" aria-hidden>
          <circle cx="60" cy="60" r="52" fill="none" strokeWidth="8" className="stroke-surface-2" />
          <circle
            cx="60"
            cy="60"
            r="52"
            fill="none"
            strokeWidth="8"
            strokeLinecap="round"
            pathLength={1}
            strokeDasharray="1"
            strokeDashoffset={1 - reading.fraction}
            className={cx('transition-[stroke-dashoffset] duration-300 ease-linear', over ? 'stroke-success' : 'stroke-primary')}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-xs font-bold tracking-[0.08em] text-muted uppercase" data-testid="timer-phase">
            {extraSession ? t('goals.extraSession') : over ? t('timer.overtime') : t('timer.remaining')}
          </span>
          <span className="big-num num mt-1 text-[3.25rem] text-ink" dir="ltr" data-testid="timer-clock" role="timer" aria-live="off">
            {over ? '+' : ''}
            {formatClock(reading.display)}
          </span>
          <span className="mt-1 text-xs text-ink-2">
            {t('timer.elapsed')} <span className="num" dir="ltr">{formatClock(reading.elapsed)}</span> · {t('timer.goal')}{' '}
            <span className="num" dir="ltr">
              {formatClock(target)}
            </span>
          </span>
          {prior > 0 && (
            <span className="mt-0.5 text-xs text-ink-2">
              {t('goals.previous')} <span className="num" dir="ltr">{formatGoalTime(prior)}</span>
            </span>
          )}
        </div>
      </div>
      {/* Announced once when it happens; the clock itself is not read out every second. */}
      <p aria-live="polite" className="min-h-6 text-center">
        {extraSession ? (
          <span className="inline-flex items-center gap-2 text-[15px] font-semibold text-primary" data-testid="timer-extra">
            <Sparkles className="size-4" aria-hidden />
            {t('timer.sessionExtra')}: <span className="num" dir="ltr">{formatGoalTime(reading.elapsed)}</span>
          </span>
        ) : over && (
          <span className={cx('inline-flex items-center gap-2 text-[15px] font-semibold text-success', celebrate && 'wt-pop-in')} data-testid="timer-achieved">
            <Trophy className="size-4" aria-hidden />
            {t('timer.achieved')}
          </span>
        )}
      </p>
      {frozen && <p className="text-xs text-muted">{t('timer.frozen', { time: formatDuration(reading.elapsed, lang) })}</p>}
    </div>
  );
}

function Interrupted({
  reading,
  timer,
  busy,
  onSave,
  onDiscard,
}: {
  reading: TimerReading;
  timer: ActiveTimer;
  busy: boolean;
  onSave: (c: Choice) => void;
  onDiscard: () => void;
}) {
  const { t, lang, formatDateTime } = useI18n();
  const away = reading.reason === 'away';
  return (
    <div className="space-y-4" data-testid="timer-interrupted">
      <Alert tone="warning">{t(away ? 'timer.interruptedAway' : reading.reason === 'clock' ? 'timer.interruptedClock' : 'timer.interruptedLong')}</Alert>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted">{t('timer.startedAt')}</dt>
        <dd className="text-ink-2">{formatDateTime(timer.startedAt)}</dd>
        <dt className="text-muted">{t('timer.lastSeen')}</dt>
        <dd className="text-ink-2">{formatDateTime(timer.lastSeenAt)}</dd>
      </dl>
      <div className="flex flex-col gap-2">
        {away && (
          <Button onClick={() => onSave('all')} loading={busy}>
            {t('timer.countUntilNow', { time: formatDuration(reading.elapsed, lang) })}
          </Button>
        )}
        <Button variant={away ? 'outline' : 'primary'} onClick={() => onSave('seen')} loading={busy} disabled={reading.seenElapsed < 1}>
          {t('timer.countUntilSeen', { time: formatDuration(reading.seenElapsed, lang) })}
        </Button>
        <Button variant="ghost" onClick={onDiscard} disabled={busy}>
          {t('timer.discard')}
        </Button>
      </div>
    </div>
  );
}

/** The saved session in the day's context: the goal, what came before it, and how this session divided. */
function Summary({ session, prior, onClose }: { session: TimedSession; prior: number; onClose: () => void }) {
  const { t, lang } = useI18n();
  const g = goalProgress(session.targetSeconds, [prior, session.durationSeconds]);
  const mine = g.entries[1];
  const rows: [string, string][] = [
    [t('timer.target'), formatDuration(session.targetSeconds, lang)],
    [t('timer.actual'), formatDuration(session.durationSeconds, lang)],
    ...(prior > 0 ? [[t('goals.previous'), formatDuration(prior, lang)] as [string, string]] : []),
    [t('timer.counted'), formatDuration(mine.counted, lang)],
    [t('timer.extra'), formatDuration(mine.extra, lang)],
    [t('goals.remaining'), formatDuration(g.remaining, lang)],
  ];
  return (
    <div className="space-y-5" data-testid="timer-summary">
      <div className={cx('flex items-center gap-3 rounded-[20px] p-4', g.completed ? 'bg-success-bg text-success' : 'bg-surface-2 text-ink')}>
        {mine.extraEntry ? <Sparkles className="size-6 shrink-0" aria-hidden /> : <Trophy className="size-6 shrink-0" aria-hidden />}
        <p className="font-semibold">{mine.extraEntry ? t('goals.timeDoneMsg') : g.completed ? t('timer.achieved') : t('timer.notAchievedTitle')}</p>
      </div>
      <dl className="grid grid-cols-2 gap-3">
        {rows.map(([k, v]) => (
          <div key={k} className="rounded-[16px] border border-border p-3">
            <dt className="text-xs text-muted">{k}</dt>
            <dd className="mt-1 text-[17px] font-semibold text-ink">{v}</dd>
          </div>
        ))}
        <div className="rounded-[16px] border border-border p-3">
          <dt className="text-xs text-muted">{t('timer.result')}</dt>
          <dd className="mt-1">
            {mine.extraEntry ? (
              <Badge tone="achievement">{t('goals.extraSession')}</Badge>
            ) : (
              <Badge tone={g.completed ? 'success' : 'neutral'}>{g.completed ? t('timer.statusAchieved') : t('timer.statusNotAchieved')}</Badge>
            )}
          </dd>
        </div>
      </dl>
      <ModalActions>
        <Button onClick={onClose}>{t('common.close')}</Button>
      </ModalActions>
    </div>
  );
}

function TodaySessions({ exercise }: { exercise: DashboardExercise }) {
  const { t, lang, formatTime, errorMessage } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  const [confirm, setConfirm] = useState<TimedSession | null>(null);
  const del = useMutation({
    mutationFn: (id: string) => repo.deleteSession(id),
    onSuccess: async () => {
      setConfirm(null);
      toast.success(t('timer.sessionDeleted'));
      await invalidateWorkoutData(qc);
    },
    onError: (err) => {
      setConfirm(null);
      toast.error(err instanceof ApiError ? errorMessage(err) : t('common.genericError'));
    },
  });
  const sessions = exercise.sessions ?? [];
  return (
    <section className="border-t border-border pt-5">
      <h3 className="mb-2 text-xs font-bold tracking-[0.08em] text-ink-2 uppercase">{t('timer.todaySessions')}</h3>
      {sessions.length === 0 ? (
        <p className="py-2 text-sm text-muted">{t('timer.noSessions')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {sessions.map((s) => (
            <li key={s.id} className="flex items-center gap-3 py-2.5 text-sm" data-testid="timer-session">
              <span className="min-w-0 flex-1">
                <span className="font-semibold text-ink">{formatDuration(s.durationSeconds, lang)}</span>
                <span className="ms-2 text-xs text-muted tabular-nums">{formatTime(s.startedAt)}</span>
                <span className="ms-2">
                  <ExtraBadge split={s.split} session format={formatGoalTime} />
                </span>
                <span className="ms-2">
                  <SyncBadge pending={s.pending} conflict={s.conflict} />
                </span>
              </span>
              <IconButton size="sm" label={t('common.delete')} onClick={() => setConfirm(s)} className="hover:bg-danger-bg hover:text-danger">
                <Trash2 className="size-4" aria-hidden />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={!!confirm}
        onClose={() => !del.isPending && setConfirm(null)}
        title={t('timer.deleteSessionTitle')}
        body={confirm ? t('timer.deleteSessionBody', { time: formatDuration(confirm.durationSeconds, lang) }) : ''}
        confirmLabel={t('common.delete')}
        loading={del.isPending}
        onConfirm={() => confirm && del.mutate(confirm.id)}
      />
    </section>
  );
}
