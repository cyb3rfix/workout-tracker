import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Minus, Pencil, Play, Timer, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { fieldErrors } from '../api/client';
import type { Dashboard, DashboardExercise, RepLog } from '../api/types';
import { DailyGoals, ExtraBadge, GoalStateBadge } from '../components/DailyGoals';
import { ExerciseIcon } from '../components/ExerciseIcon';
import { goalProgress } from '../lib/progress';
import { SyncBadge } from '../components/SyncStatus';
import { TimerDialog, useActiveTimer } from '../components/TimerDialog';
import { PastWorkoutDialog, addDays } from '../components/PastWorkoutDialog';
import { useToast } from '../components/Toast';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Input,
  IconButton,
  Modal,
  PageHeader,
  ProgressBar,
  RepBlocks,
  SectionTitle,
  Skeleton,
  Textarea,
  Ticker,
  cx,
  ConfirmDialog,
  ModalActions,
  pressable,
} from '../components/ui';
import { WaveArt } from '../components/Logo';
import { useI18n } from '../i18n/I18nProvider';
import { useAuth } from '../lib/auth';
import { formatClock, formatDuration, formatGoalTime } from '../lib/duration';
import { useBecame } from '../lib/motion';
import { readTimer } from '../lib/timer';
import { uuid } from '../lib/uuid';
import { checkCount, isolate } from '../lib/validate';
import { repo, savedOffline } from '../offline/repo';

export const DASHBOARD_KEY = ['dashboard'];

/** Everything that derives from logs must be refetched after a change. */
export function invalidateLogData(qc: ReturnType<typeof useQueryClient>) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: DASHBOARD_KEY }),
    qc.invalidateQueries({ queryKey: ['stats'] }),
    qc.invalidateQueries({ queryKey: ['logs'] }),
    qc.invalidateQueries({ queryKey: ['sessions'] }),
  ]);
}

export function StatusBadge({ status }: { status: DashboardExercise['status'] }) {
  const { t } = useI18n();
  if (status === 'COMPLETED') return <Badge tone="success">{t('dash.statusCompleted')}</Badge>;
  if (status === 'IN_PROGRESS') return <Badge tone="accent">{t('dash.statusInProgress')}</Badge>;
  return <Badge tone="neutral">{t('dash.statusNotStarted')}</Badge>;
}

export function DashboardPage() {
  const { t, lang } = useI18n();
  const { user } = useAuth();
  const { data, isPending, error, refetch } = useQuery({
    queryKey: DASHBOARD_KEY,
    queryFn: repo.dashboard,
    // The day can roll over while the tab is open; a periodic refresh keeps "today" honest.
    refetchInterval: 5 * 60_000,
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = data?.exercises.find((e) => e.id === selectedId) ?? null;
  const [addingPast, setAddingPast] = useState(false);
  const [timingId, setTimingId] = useState<string | null>(null);
  const active = useActiveTimer();
  const ordered = useImportanceOrder(data);
  // The unfinished timer's exercise, even if it is no longer on today's list (the day rolled over, or it was
  // withdrawn): the session can always be finished or discarded.
  const timing =
    data?.exercises.find((e) => e.id === timingId) ??
    (active && timingId === active.exerciseId ? timerExercise(active) : null);
  // Yesterday, unless the account was created today.
  const defaultPastDay = data ? [addDays(data.date, -1), data.loggableFrom].sort().at(-1)! : '';

  // Greeting by the time of day (§7.2): morning 5–12, afternoon 12–17, evening otherwise.
  const hour = new Date().getHours();
  const greeting = hour >= 5 && hour < 12 ? 'dash.morning' : hour >= 12 && hour < 17 ? 'dash.afternoon' : 'dash.evening';
  const eyebrow =
    data &&
    new Intl.DateTimeFormat(lang === 'ar' ? 'ar-u-nu-latn' : 'en-US', {
      timeZone: 'UTC',
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    })
      .formatToParts(new Date(`${data.date}T00:00:00Z`))
      .filter((p) => p.type !== 'literal')
      .map((p) => p.value)
      .join(' · ')
      .replace(/ · (\d+)$/, ' $1');

  return (
    <div className="space-y-9">
      <PageHeader eyebrow={eyebrow} title={t(greeting, { name: isolate(user?.username ?? '') })} />

      {isPending ? (
        <DashboardSkeleton />
      ) : error ? (
        <Card>
          <ErrorState error={error} onRetry={() => refetch()} />
        </Card>
      ) : data.exercises.length === 0 ? (
        <Card>
          <EmptyState title={t('dash.emptyTitle')} body={t('dash.emptyBody')} />
        </Card>
      ) : (
        <>
          {active && <ActiveTimerBanner onOpen={() => setTimingId(active.exerciseId)} />}
          <TodayHero data={data} />
          <DailyGoals data={data} />

          <div className="grid gap-9 lg:grid-cols-[minmax(0,2fr)_minmax(260px,1fr)] lg:gap-14">
            <section aria-labelledby="dash-today" className="min-w-0">
              <SectionTitle
                id="dash-today"
                aside={
                  <button
                    type="button"
                    onClick={() => setAddingPast(true)}
                    className="rounded-full px-1 text-[15px] font-semibold text-primary transition-opacity hover:opacity-80"
                  >
                    + {t('past.add')}
                  </button>
                }
              >
                {t('dash.todaysSet')}
              </SectionTitle>
              <Card flush>
                <ol className="divide-y divide-border px-5 sm:px-8">
                  {ordered.map((ex, i) => (
                    <li key={ex.id} className="animate-rise" style={{ animationDelay: `${Math.min(i, 6) * 35}ms` }}>
                      {ex.goalType === 'DURATION' ? (
                        <TimedRow exercise={ex} index={i + 1} running={active?.exerciseId === ex.id} onOpen={() => setTimingId(ex.id)} />
                      ) : (
                        <ExerciseRow exercise={ex} index={i + 1} onOpen={() => setSelectedId(ex.id)} />
                      )}
                    </li>
                  ))}
                </ol>
              </Card>
            </section>
            <Timeline exercises={data.exercises} />
          </div>
        </>
      )}

      <LogModal exercise={selected} onClose={() => setSelectedId(null)} />
      <TimerDialog exercise={timing} date={active && active.exerciseId === timingId ? active.date : (data?.date ?? '')} onClose={() => setTimingId(null)} />
      {data && <PastWorkoutDialog mode="add" open={addingPast} onClose={() => setAddingPast(false)} defaultDate={defaultPastDay} />}
    </div>
  );
}

/**
 * Exercises still to do come first, finished ones sink to the end. The order is fixed when the day's list is
 * first shown (or its set of exercises changes), so a row never jumps away while the user is logging into it.
 */
function useImportanceOrder(data: Dashboard | undefined): DashboardExercise[] {
  const key = data ? `${data.date}|${data.exercises.map((e) => e.id).join(',')}` : '';
  const order = useMemo(() => {
    if (!data) return [];
    return data.exercises
      .map((e, i) => ({
        id: e.id,
        rank: (e.status === 'COMPLETED' ? 1 : 0) * 1000 + i,
      }))
      .sort((a, b) => a.rank - b.rank)
      .map((e) => e.id);
    // Only the list identity re-sorts; status changes during the session keep positions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!data) return [];
  const byId = new Map(data.exercises.map((e) => [e.id, e]));
  return order.map((id) => byId.get(id)).filter((e): e is DashboardExercise => !!e);
}

/**
 * Hero (§7.2): today's reps as the big number, "of N goal", rep blocks, and three mini stats
 * (reps left / exercises done / sets). Every figure comes straight from the dashboard data.
 */
function TodayHero({ data }: { data: Dashboard }) {
  const { t, formatNumber } = useI18n();
  const { summary, exercises } = data;
  const { lang } = useI18n();
  const allDone = summary.completedExercises === summary.exercises;
  const celebrated = useBecame(allDone, true);
  // Repetitions and time are never added together: the big number counts repetitions only.
  const repItems = exercises.filter((e) => e.goalType !== 'DURATION');
  const hasTimed = repItems.length < exercises.length;
  const target = repItems.reduce((sum, e) => sum + e.dailyTarget, 0);
  const remaining = repItems.reduce((sum, e) => sum + e.remaining, 0);
  const sets = repItems.reduce((sum, e) => sum + e.logs.length, 0);
  const repsDone = repItems.every((e) => e.status === 'COMPLETED');
  // Progress toward the goal counts each exercise up to its own target; reps past it are a bonus.
  const towardGoal = target - remaining;
  const beyond = repsDone ? summary.repsToday - target : 0;
  const stats = [
    { label: t('dash.repsLeft'), value: formatNumber(remaining) },
    {
      label: t('dash.exercisesShort'),
      value: `${formatNumber(summary.completedExercises)}/${formatNumber(summary.exercises)}`,
    },
    hasTimed
      ? { label: t('dash.timeToday'), value: formatDuration(summary.secondsToday ?? 0, lang), words: true }
      : { label: t('dash.sets'), value: formatNumber(sets) },
  ];
  return (
    <section aria-labelledby="hero-label" className="relative overflow-hidden rounded-[32px] bg-hero p-6 text-on-hero sm:p-10 sm:pb-11">
      {celebrated > 0 && <span key={celebrated} aria-hidden className="wt-celebrate pointer-events-none absolute inset-0 rounded-[32px]" />}
      {/* Faint wave line art behind the figures. */}
      <WaveArt
        className="pointer-events-none absolute -end-6 -top-4 hidden h-72 w-[26rem] text-on-hero opacity-[0.12] md:block rtl:-scale-x-100"
        strokeWidth={5}
      />
      <div className="relative flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0 flex-1 lg:max-w-[56rem]">
          <p id="hero-label" className="text-xs font-bold tracking-[0.1em] uppercase opacity-80">
            {t('dash.heroLabel')}
          </p>
          <div className="mt-3 flex flex-wrap items-end gap-x-4 gap-y-2">
            <span className="big-num text-[5rem] sm:text-[8.5rem]">
              <Ticker value={formatNumber(summary.repsToday)} className="num" />
            </span>
            <span className="font-display mb-2 text-2xl italic opacity-85 sm:mb-4 sm:text-[2rem]">
              {t('dash.ofGoal', { n: formatNumber(target) })}
            </span>
            {beyond > 0 && (
              <Badge tone="achievement" className="mb-2.5 px-3.5 py-2 text-[0.9375rem] sm:mb-5">
                {t('dash.beyond', { n: formatNumber(beyond) })}
              </Badge>
            )}
          </div>
          <RepBlocks
            onHero
            done={repsDone ? summary.repsToday : towardGoal}
            target={target}
            label={t('dash.overall')}
            className="mt-6 max-w-[54rem]"
          />
          <p className="mt-5 text-[15px] opacity-90" aria-live="polite">
            {allDone ? t('dash.goalDone') : remaining > 0 ? t('dash.goalLeft', { n: formatNumber(remaining) }) : t('dash.timedLeft')}
          </p>
        </div>
        <dl className="grid shrink-0 grid-cols-3 rounded-[20px] bg-on-hero/[0.07] py-1 lg:min-w-[19rem]">
          {stats.map((s, i) => (
            <div key={s.label} className={cx('min-w-0 px-4 py-3 sm:px-5', i > 0 && 'border-s border-on-hero/20')}>
              <dd className="big-num text-[2.5rem] sm:text-[3rem]">
                {/* A duration is words ("27 د 1 ث"): forcing it left-to-right would pair each number with the wrong unit in Arabic. */}
                <Ticker value={s.value} className={'words' in s ? 'tabular-nums [unicode-bidi:isolate]' : 'num'} />
              </dd>
              <dt className="mt-2 truncate text-[13px] opacity-85">{s.label}</dt>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

/** Dot colours that follow each exercise (by its position in today's list), never its rank. */
const DOTS = ['bg-chart-1', 'bg-chart-2', 'bg-chart-3', 'bg-scale-4'];

/** Timeline (§6/§7.2): today's latest entries, newest first, on a 2px rail with a dot per exercise. */
function Timeline({ exercises }: { exercises: DashboardExercise[] }) {
  const { t } = useI18n();
  const dot = new Map(exercises.map((e, i) => [e.id, DOTS[i] ?? 'bg-muted']));
  const entries = exercises
    .flatMap((ex) => [
      ...ex.logs.map((log) => ({ log, ex })),
      // A timed session reads like an entry: its length instead of a count, at the time it ended.
      ...(ex.sessions ?? []).map((x) => ({
        log: { id: x.id, reps: 0, note: null, createdAt: x.completedAt, updatedAt: x.createdAt, pending: x.pending, conflict: x.conflict, seconds: x.durationSeconds, split: x.split ?? undefined },
        ex,
      })),
    ])
    .sort((a, b) => b.log.createdAt.localeCompare(a.log.createdAt))
    .slice(0, 8);
  // Rows present on first show appear with the page; rows added later slide in.
  const seen = useRef<Set<string> | null>(null);
  const fresh = (id: string) => seen.current !== null && !seen.current.has(id);
  useEffect(() => {
    seen.current = new Set([...(seen.current ?? []), ...entries.map((e) => e.log.id)]);
  });
  return (
    <section aria-labelledby="dash-recent" className="min-w-0">
      <SectionTitle id="dash-recent">{t('dash.timeline')}</SectionTitle>
      {entries.length === 0 ? (
        <p className="border-s-2 border-border ps-5 text-sm text-ink-2">{t('dash.timelineEmpty')}</p>
      ) : (
        <ol className="relative">
          {entries.map(({ log, ex }, i) => (
            <TimelineRow key={log.id} log={log} ex={ex} dot={dot.get(ex.id)!} last={i === entries.length - 1} animate={fresh(log.id)} />
          ))}
        </ol>
      )}
    </section>
  );
}

function TimelineRow({
  log,
  ex,
  dot,
  last,
  animate,
}: {
  log: RepLog & { seconds?: number };
  ex: DashboardExercise;
  dot: string;
  last: boolean;
  animate: boolean;
}) {
  const { t, lang, formatTime, formatNumber } = useI18n();
  // Decided once at mount, so a later re-render cannot cut the entrance short.
  const [enter] = useState(animate);
  return (
    <li className={cx('relative flex gap-4 pb-6', enter && 'animate-rise')}>
      {!last && <span aria-hidden className="absolute start-[4.5px] top-3 bottom-0 w-0.5 bg-border" />}
      <span aria-hidden className={cx('relative mt-[5px] size-[11px] shrink-0 rounded-full', dot)} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-semibold text-ink">{ex.name}</span>
        <span className="block truncate text-[13px] text-ink-2">
          {log.seconds !== undefined ? (
            <span>{formatDuration(log.seconds, lang)}</span>
          ) : (
            <>
              <span className="num">{formatNumber(log.reps)}</span> {t('common.reps')}
            </>
          )}
          {log.note && (
            <>
              {' · '}
              <bdi>{log.note}</bdi>
            </>
          )}
        </span>
        {log.split && log.split.extra > 0 && (
          <span className="mt-1.5 block">
            <ExtraBadge split={log.split} session={log.seconds !== undefined} format={log.seconds !== undefined ? formatGoalTime : formatNumber} />
          </span>
        )}
        {(log.pending || log.conflict) && (
          <span className="mt-1.5 block">
            <SyncBadge pending={log.pending} conflict={log.conflict} />
          </span>
        )}
      </span>
      <span className="shrink-0 pt-0.5 text-[13px] text-ink-2 tabular-nums">{formatTime(log.createdAt)}</span>
    </li>
  );
}

/** Status chip (§7.2): past the target → "✦ ×N goal" / "✦ +N extra"; at the target → "Done"; else none. */
function RowChip({ ex }: { ex: DashboardExercise }) {
  const { t, formatNumber } = useI18n();
  if (ex.dailyTarget > 0 && ex.completed > ex.dailyTarget) {
    const times = Math.floor(ex.completed / ex.dailyTarget);
    return (
      <Badge tone="achievement">
        {times >= 2
          ? t('dash.chipTimes', { n: formatNumber(times) })
          : t('dash.chipExtra', {
              n: formatNumber(ex.completed - ex.dailyTarget),
            })}
      </Badge>
    );
  }
  if (ex.status === 'COMPLETED') return <Badge tone="done">{t('dash.chipDone')}</Badge>;
  return null;
}

/** One exercise in "Today's set": index, icon + name + chip, tip, 4px progress line, count, − and + Log. */
function ExerciseRow({ exercise: ex, index, onOpen }: { exercise: DashboardExercise; index: number; onOpen: () => void }) {
  const { t, formatNumber } = useI18n();
  const completedNow = useBecame(ex.status, 'COMPLETED');
  const nameId = `ex-${ex.id}`;
  return (
    <div className="relative flex flex-wrap items-center gap-x-5 gap-y-4 py-6 sm:flex-nowrap sm:py-7">
      {completedNow > 0 && (
        <span key={completedNow} aria-hidden className="wt-celebrate pointer-events-none absolute inset-0 -mx-3 rounded-[20px]" />
      )}
      <span aria-hidden className="font-display hidden w-10 shrink-0 text-[2rem] leading-none font-light text-primary italic sm:block">
        {String(index).padStart(2, '0')}
      </span>
      <div className="flex min-w-0 flex-1 basis-full items-start sm:basis-auto">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <ExerciseIcon icon={ex.icon} size="sm" />
            <h3 id={nameId} className="truncate text-[17px] font-semibold text-ink">
              {ex.name}
            </h3>
            <span key={ex.status} className={cx(completedNow > 0 && 'wt-pop-in')}>
              <RowChip ex={ex} />
            </span>
          </div>
          {ex.description && (
            <p dir="auto" className="mt-1.5 line-clamp-2 text-[15px] text-ink-2">
              {ex.description}
            </p>
          )}
          <div className="mt-3 max-w-[32rem]">
            <ProgressBar value={ex.progress} label={`${ex.name} ${t('dash.progress')}`} />
          </div>
        </div>
      </div>
      <div className="me-auto text-start sm:me-0 sm:text-end">
        <div className="big-num text-[2.5rem] text-ink sm:text-[3rem]">
          <Ticker value={formatNumber(ex.completed)} className="num" />
        </div>
        <div className="mt-1 text-[13px] whitespace-nowrap text-ink-2">{t('dash.ofTarget', { n: formatNumber(ex.dailyTarget) })}</div>
      </div>
      <div className="flex shrink-0 items-center gap-2.5">
        <RemoveLastButton exercise={ex} describedBy={nameId} />
        <Button variant="ink" onClick={onOpen} aria-label={`${t('dash.logReps')}: ${ex.name}`}>
          + {t('dash.log')}
        </Button>
      </div>
    </div>
  );
}

/** A timed exercise in "Today's set": the day's total time against the goal, and Start (or Open, while it runs). */
function TimedRow({ exercise: ex, index, running, onOpen }: { exercise: DashboardExercise; index: number; running: boolean; onOpen: () => void }) {
  const { t, lang } = useI18n();
  const completedNow = useBecame(ex.status, 'COMPLETED');
  const g = ex.goal;
  const target = ex.targetSeconds ?? 0;
  return (
    <div className="relative flex flex-wrap items-center gap-x-5 gap-y-4 py-6 sm:flex-nowrap sm:py-7" data-testid="timed-row">
      {completedNow > 0 && (
        <span key={completedNow} aria-hidden className="wt-celebrate pointer-events-none absolute inset-0 -mx-3 rounded-[20px]" />
      )}
      <span aria-hidden className="font-display hidden w-10 shrink-0 text-[2rem] leading-none font-light text-primary italic sm:block">
        {String(index).padStart(2, '0')}
      </span>
      <div className="flex min-w-0 flex-1 basis-full items-start sm:basis-auto">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <ExerciseIcon icon={ex.icon} size="sm" />
            <h3 className="truncate text-[17px] font-semibold text-ink">{ex.name}</h3>
            <Badge tone="neutral">
              <Timer className="size-3" aria-hidden />
              {t('dash.timed')}
            </Badge>
            {g.extra > 0 ? (
              <Badge tone="achievement">{t('dash.chipExtra', { n: formatGoalTime(g.extra) })}</Badge>
            ) : (
              g.completed && <Badge tone="done">{t('dash.chipDone')}</Badge>
            )}
          </div>
          {ex.description && (
            <p dir="auto" className="mt-1.5 line-clamp-2 text-[15px] text-ink-2">
              {ex.description}
            </p>
          )}
          <div className="mt-3 max-w-[32rem]">
            <ProgressBar value={ex.progress} label={`${ex.name} ${t('dash.progress')}`} />
          </div>
        </div>
      </div>
      <div className="me-auto text-start sm:me-0 sm:text-end">
        <div className="big-num num text-[2.25rem] text-ink sm:text-[2.75rem]" dir="ltr">
          {formatGoalTime(g.actual)}
        </div>
        <div className="mt-1 text-[13px] whitespace-nowrap text-ink-2">{t('dash.ofTime', { time: formatDuration(target, lang) })}</div>
      </div>
      <div className="flex shrink-0 items-center gap-2.5">
        <Button variant={running ? 'primary' : 'ink'} onClick={onOpen} aria-label={`${t(running ? 'dash.openTimer' : 'timer.start')}: ${ex.name}`}>
          {running ? <Timer className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />}
          {t(running ? 'dash.openTimer' : 'timer.start')}
        </Button>
      </div>
    </div>
  );
}

/** Shown while a timer is unfinished (also after a reload or reopening the app): it never restarts by itself. */
function ActiveTimerBanner({ onOpen }: { onOpen: () => void }) {
  const { t } = useI18n();
  const active = useActiveTimer();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  if (!active) return null;
  const r = readTimer(active, now);
  const interrupted = r.phase === 'interrupted';
  return (
    <div
      role="status"
      data-testid="timer-banner"
      className={cx(
        'flex flex-wrap items-center gap-3 rounded-[20px] border px-4 py-3 text-sm',
        interrupted ? 'border-danger/30 bg-danger-bg text-danger' : 'border-border bg-surface text-ink',
      )}
    >
      <Timer className="size-5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="font-semibold">{t(interrupted ? 'dash.timerInterrupted' : active.durationSeconds !== undefined ? 'dash.timerUnsaved' : 'dash.timerRunning')}</span>{' '}
        <bdi>{active.exerciseName}</bdi>
        {!interrupted && active.durationSeconds === undefined && (
          <span className="num ms-2 text-ink-2" dir="ltr">
            {formatClock(r.elapsed)}
          </span>
        )}
      </span>
      <Button size="sm" variant={interrupted ? 'danger' : 'ink'} onClick={onOpen}>
        {t(interrupted ? 'dash.timerReview' : 'dash.openTimer')}
      </Button>
    </div>
  );
}

/** A stand-in for the timer's exercise when today's list no longer has it. */
function timerExercise(a: { exerciseId: string; exerciseName: string; targetSeconds: number }): DashboardExercise {
  return {
    id: a.exerciseId,
    name: a.exerciseName,
    description: null,
    icon: '',
    goalType: 'DURATION',
    dailyTarget: 1,
    targetSeconds: a.targetSeconds,
    completed: 0,
    remaining: 0,
    progress: 0,
    status: 'NOT_STARTED',
    goal: goalOf(a.targetSeconds),
    logs: [],
    sessions: [],
  };
}

function goalOf(target: number) {
  const { entries: _e, ...g } = goalProgress(target, []);
  return g;
}

/** "−": removes the latest entry logged today for this exercise (repo.deleteLog), after a confirm dialog (§8). */
function RemoveLastButton({ exercise: ex, describedBy }: { exercise: DashboardExercise; describedBy: string }) {
  const { t, errorMessage, formatNumber, formatTime } = useI18n();
  const toast = useToast();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const last = ex.logs.reduce<RepLog | null>((a, l) => (!a || l.createdAt > a.createdAt ? l : a), null);

  const mutation = useMutation({
    mutationFn: (id: string) => repo.deleteLog(id),
    onSuccess: async () => {
      setOpen(false);
      toast.success(t('log.deleted'));
      await invalidateLogData(qc);
    },
    onError: (err) => {
      toast.error(errorMessage(err));
      setOpen(false);
      void invalidateLogData(qc);
    },
  });

  return (
    <>
      <button
        type="button"
        disabled={!last}
        onClick={() => setOpen(true)}
        aria-label={t('dash.removeLast')}
        aria-describedby={describedBy}
        title={t('dash.removeLast')}
        className={cx(
          'flex size-[46px] items-center justify-center rounded-full border-[1.5px] border-border text-ink hover:border-border-strong hover:bg-surface-2',
          pressable,
        )}
      >
        <Minus className="size-4" aria-hidden />
      </button>
      {last && (
        <ConfirmDialog
          open={open}
          onClose={() => !mutation.isPending && setOpen(false)}
          title={t('dash.removeLastTitle')}
          body={t('dash.removeLastBody', {
            reps: formatNumber(last.reps),
            name: ex.name,
            time: formatTime(last.createdAt),
          })}
          confirmLabel={t('dash.removeLastConfirm')}
          loading={mutation.isPending}
          onConfirm={() => mutation.mutate(last.id)}
        />
      )}
    </>
  );
}

function LogModal({ exercise, onClose }: { exercise: DashboardExercise | null; onClose: () => void }) {
  const { t, formatNumber } = useI18n();
  return (
    <Modal open={!!exercise} onClose={onClose} title={exercise ? t('log.title', { name: exercise.name }) : ''}>
      {exercise && (
        <>
          <div className="mb-6 rounded-[20px] bg-surface-2 p-4">
            <div className="flex items-center gap-3">
              <ExerciseIcon icon={exercise.icon} size="sm" />
              <div className="num flex-1 text-sm text-ink">
                <span className="font-semibold">{formatNumber(exercise.completed)}</span> / {formatNumber(exercise.dailyTarget)}{' '}
                {t('common.reps')}
              </div>
              <GoalStateBadge state={exercise.goal.state} />
            </div>
            <dl className="mt-3 grid grid-cols-3 gap-2 text-[13px]" data-testid="log-goal">
              {(
                [
                  ['goals.dailyGoal', exercise.goal.required],
                  ['goals.previous', exercise.goal.actual],
                  ['goals.remaining', exercise.goal.remaining],
                ] as const
              ).map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <dt className="truncate text-ink-2">{t(k)}</dt>
                  <dd className="num font-semibold text-ink">{formatNumber(v)}</dd>
                </div>
              ))}
            </dl>
            <div className="mt-3">
              <ProgressBar
                size="sm"
                value={exercise.progress}
                tone={exercise.status === 'COMPLETED' ? 'success' : 'accent'}
                label={`${exercise.name} ${t('dash.progress')}`}
              />
            </div>
          </div>
          {exercise.goal.completed && (
            <div role="status" data-testid="extra-notice" className="mb-5 flex gap-3 rounded-[20px] bg-accent px-4 py-3 text-sm text-on-accent">
              <span aria-hidden>✦</span>
              <span className="min-w-0 flex-1">
                <span className="me-2 font-bold">{t('goals.extraSession')}</span>
                {t('goals.repsDoneMsg')}
              </span>
            </div>
          )}
          {/* key resets the form for each exercise */}
          <NewLogForm key={exercise.id} exercise={exercise} onClose={onClose} />
          <TodayLogs exercise={exercise} />
        </>
      )}
    </Modal>
  );
}

function NewLogForm({ exercise, onClose }: { exercise: DashboardExercise; onClose: () => void }) {
  const { t, errorMessage, formatNumber } = useI18n();
  const toast = useToast();
  const qc = useQueryClient();
  const [reps, setReps] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ reps?: string; note?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // One id per intended entry: a retried request (double click, flaky network) is stored once.
  const requestId = useRef(uuid());

  useEffect(() => inputRef.current?.focus(), []);

  const mutation = useMutation({
    mutationFn: (body: { exerciseId: string; reps: number; note: string | null; clientRequestId: string }) => repo.createLog(body),
    onSuccess: async (_res, vars) => {
      requestId.current = uuid();
      toast.success(
        t('log.saved', { reps: formatNumber(vars.reps), name: exercise.name }) + (savedOffline() ? ` ${t('sync.savedLocally')}` : ''),
      );
      await invalidateLogData(qc);
      onClose();
    },
    onError: (err) => {
      const fe = fieldErrors(err);
      if (fe.reps || fe.note) setErrors({ reps: fe.reps, note: fe.note });
      else setFormError(errorMessage(err));
      // The exercise may have been withdrawn meanwhile; refresh the cards.
      void qc.invalidateQueries({ queryKey: DASHBOARD_KEY });
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const r = checkCount(reps);
    const n = note.trim().length > 280 ? t('validation.note') : undefined;
    setErrors({ reps: r ? t(r) : undefined, note: n });
    if (r || n) return;
    mutation.mutate({
      exerciseId: exercise.id,
      reps: Number(reps),
      note: note.trim() || null,
      clientRequestId: requestId.current,
    });
  };

  const quick = [...new Set([exercise.remaining, 5, 10, 20].filter((n) => n > 0))].slice(0, 4);
  // How the typed amount would divide between what is left of the goal and extra reps.
  const typed = /^\d+$/.test(reps) ? Number(reps) : 0;
  const willExtra = Math.max(typed - exercise.goal.remaining, 0);

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {formError && <Alert>{formError}</Alert>}
      <Field label={t('log.reps')} error={errors.reps}>
        {(id, d) => (
          <Input
            ref={inputRef}
            id={id}
            aria-describedby={d}
            invalid={!!errors.reps}
            type="number"
            inputMode="numeric"
            min={1}
            max={10000}
            step={1}
            dir="ltr"
            className="num text-lg"
            value={reps}
            onChange={(e) => setReps(e.target.value)}
            onKeyDown={(e) => {
              // Reject characters that would let the browser accept non-integers.
              if (['e', 'E', '+', '-', '.', ','].includes(e.key)) e.preventDefault();
            }}
          />
        )}
      </Field>
      {typed > 0 && willExtra > 0 && !exercise.goal.completed && (
        <p className="text-[13px] text-ink-2" data-testid="log-split-hint">
          {t('goals.willCount', { counted: formatNumber(typed - willExtra), extra: formatNumber(willExtra) })}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] text-ink-2">{t('log.quickAdd')}:</span>
        {quick.map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => setReps(String(n))}
            className={cx(
              'num h-10 min-w-14 rounded-full border-[1.5px] px-4 text-sm font-semibold transition-[background-color,border-color,color,scale] duration-(--dur-hover) active:scale-95 active:duration-(--dur-press)',
              reps === String(n)
                ? 'border-ink bg-ink text-on-ink'
                : 'border-border bg-surface text-ink-2 hover:border-border-strong hover:bg-surface-2 hover:text-ink',
            )}
          >
            +{n}
          </button>
        ))}
      </div>
      <Field label={t('log.note')} optional error={errors.note}>
        {(id, d) => (
          <Textarea
            id={id}
            aria-describedby={d}
            invalid={!!errors.note}
            rows={2}
            maxLength={280}
            placeholder={t('log.notePlaceholder')}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        )}
      </Field>
      <ModalActions>
        <Button type="button" variant="outline" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={mutation.isPending}>
          {t('log.save')}
        </Button>
      </ModalActions>
    </form>
  );
}

function TodayLogs({ exercise }: { exercise: DashboardExercise }) {
  const { t, formatTime, formatNumber } = useI18n();
  const [editingId, setEditingId] = useState<string | null>(null);

  return (
    <section className="mt-7 border-t border-border pt-5">
      <h3 className="mb-2 text-xs font-bold tracking-[0.08em] text-ink-2 uppercase">{t('log.todayEntries')}</h3>
      {exercise.logs.length === 0 ? (
        <p className="py-2 text-sm text-muted">{t('log.noEntries')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {exercise.logs.map((log) =>
            editingId === log.id ? (
              <li key={log.id} className="wt-fade-in py-3">
                <EditLogForm log={log} onDone={() => setEditingId(null)} />
              </li>
            ) : (
              <li key={log.id} className="flex items-center gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-ink">
                    <span className="num font-semibold">{formatNumber(log.reps)}</span> {t('common.reps')}
                    <span className="ms-2 tabular-nums text-xs text-muted">{formatTime(log.createdAt)}</span>
                    <span className="ms-2">
                      <ExtraBadge split={log.split} format={formatNumber} />
                    </span>
                    <span className="ms-2">
                      <SyncBadge pending={log.pending} conflict={log.conflict} />
                    </span>
                  </div>
                  {log.note && <p className="truncate text-xs text-muted">{log.note}</p>}
                </div>
                <IconButton size="sm" label={t('log.edit')} onClick={() => setEditingId(log.id)}>
                  <Pencil className="size-4" aria-hidden />
                </IconButton>
                <DeleteLogButton log={log} />
              </li>
            ),
          )}
        </ul>
      )}
    </section>
  );
}

function EditLogForm({ log, onDone }: { log: RepLog; onDone: () => void }) {
  const { t, errorMessage } = useI18n();
  const toast = useToast();
  const qc = useQueryClient();
  const [reps, setReps] = useState(String(log.reps));
  const [note, setNote] = useState(log.note ?? '');
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: (body: { reps: number; note: string | null }) => repo.updateLog(log.id, body),
    onSuccess: async () => {
      toast.success(t('log.updated'));
      await invalidateLogData(qc);
      onDone();
    },
    onError: (err) => {
      setError(errorMessage(err));
      void invalidateLogData(qc);
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = checkCount(reps);
    if (r) return setError(t(r));
    setError(null);
    mutation.mutate({ reps: Number(reps), note: note.trim() || null });
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-2">
      {error && <Alert>{error}</Alert>}
      <div className="flex gap-2">
        <Input
          aria-label={t('log.reps')}
          type="number"
          inputMode="numeric"
          min={1}
          max={10000}
          dir="ltr"
          className="num w-24 shrink-0"
          value={reps}
          onChange={(e) => setReps(e.target.value)}
          autoFocus
        />
        <Input
          aria-label={t('log.note')}
          maxLength={280}
          placeholder={t('log.notePlaceholder')}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" size="sm" loading={mutation.isPending}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}

function DeleteLogButton({ log }: { log: RepLog }) {
  const { t, errorMessage, formatNumber } = useI18n();
  const toast = useToast();
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);

  const mutation = useMutation({
    mutationFn: () => repo.deleteLog(log.id),
    onSuccess: async () => {
      toast.success(t('log.deleted'));
      await invalidateLogData(qc);
    },
    onError: (err) => {
      toast.error(errorMessage(err));
      setConfirming(false);
      void invalidateLogData(qc);
    },
  });

  if (confirming) {
    return (
      <div className="flex items-center gap-1">
        <span className="sr-only">{t('log.confirmDelete', { reps: formatNumber(log.reps) })}</span>
        <Button size="sm" variant="danger" loading={mutation.isPending} onClick={() => mutation.mutate()}>
          {t('common.delete')}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
          {t('common.cancel')}
        </Button>
      </div>
    );
  }
  return (
    <IconButton size="sm" label={t('common.delete')} onClick={() => setConfirming(true)} className="hover:bg-danger-bg hover:text-danger">
      <Trash2 className="size-4" aria-hidden />
    </IconButton>
  );
}

function DashboardSkeleton() {
  return (
    <div className="space-y-9" aria-hidden>
      <Skeleton className="h-80 rounded-[32px] lg:h-72" />
      <div className="grid gap-9 lg:grid-cols-[minmax(0,2fr)_minmax(260px,1fr)] lg:gap-14">
        <Skeleton className="h-96 rounded-[28px]" />
        <Skeleton className="h-64" />
      </div>
    </div>
  );
}
