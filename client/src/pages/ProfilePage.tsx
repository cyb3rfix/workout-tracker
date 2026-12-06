import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { ExerciseStat, LogEntry, Range, SessionEntry, Summary, Timeline } from '../api/types';
import { SyncBadge } from '../components/SyncStatus';
import { ConsistencyHeatmap, DailyRepsChart, DailyTimeChart, SplitBar, isWeekly, useSeriesAssignment } from '../components/Charts';
import { ExtraBadge } from '../components/DailyGoals';
import { ExerciseIcon } from '../components/ExerciseIcon';
import { PastWorkoutDialog } from '../components/PastWorkoutDialog';
import { useToast } from '../components/Toast';
import {
  Badge,
  Card,
  CardTitle,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  IconButton,
  PageHeader,
  Pagination,
  RangePicker,
  SectionTitle,
  Skeleton,
  StatGrid,
  StatTile,
  cx,
  tableHead,
  tableRow,
  td as cellTd,
  th,
} from '../components/ui';
import { useI18n } from '../i18n/I18nProvider';
import type { MessageKey } from '../i18n/messages';
import { formatDuration, formatGoalTime } from '../lib/duration';
import { repo } from '../offline/repo';
import { invalidateLogData } from './DashboardPage';

const RANGES: Range[] = ['7d', '30d', '90d', '365d', 'all'];

/** The selected range is remembered on this device and drives every block on the page (§7.3). */
function useRange(): [Range, (r: Range) => void] {
  const [range, setRange] = useState<Range>(() => {
    try {
      const r = localStorage.getItem('wt.range') as Range | null;
      return r && RANGES.includes(r) ? r : '30d';
    } catch {
      return '30d';
    }
  });
  const pick = (r: Range) => {
    setRange(r);
    try {
      localStorage.setItem('wt.range', r);
    } catch {
      /* ignore */
    }
  };
  return [range, pick];
}

export function ProfilePage() {
  const { t, lang } = useI18n();
  const [range, setRange] = useRange();
  const summary = useQuery({
    queryKey: ['stats', 'summary'],
    queryFn: repo.summary,
  });
  const exercises = useQuery({
    queryKey: ['stats', 'exercises'],
    queryFn: repo.exerciseStats,
  });
  const timeline = useQuery({
    queryKey: ['stats', 'timeline', range],
    queryFn: () => repo.timeline(range),
    placeholderData: keepPreviousData,
  });

  const timed = useQuery({
    queryKey: ['sessions', 'stats', range],
    queryFn: () => repo.timedStats(range),
    placeholderData: keepPreviousData,
  });

  const s = summary.data;
  const hasSessions = !!timed.data && (timed.data.summary.sessions > 0 || timed.data.exercises.length > 0);
  const noActivity = s && s.totalLogs === 0 && !hasSessions;
  const tl = timeline.data;
  // "NOV 7 — DEC 5, 2026": the dates the blocks below cover.
  const first = tl?.days[0]?.date ?? tl?.from;
  const eyebrow =
    tl &&
    first &&
    new Intl.DateTimeFormat(lang === 'ar' ? 'ar-u-nu-latn' : 'en-US', {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    })
      .formatRange(new Date(`${first}T00:00:00Z`), new Date(`${tl.to}T00:00:00Z`))
      .replace(/\s[–-]\s/, ' — ');

  return (
    <div className="space-y-9">
      <PageHeader
        eyebrow={eyebrow || undefined}
        title={t('progress.title')}
        actions={
          !noActivity && (
            <RangePicker
              label={t('progress.range')}
              value={range}
              onChange={setRange}
              options={RANGES.map((r) => ({
                value: r,
                label: t(`profile.range.${r}` as MessageKey),
              }))}
            />
          )
        }
      />

      {summary.isPending || (!noActivity && timeline.isPending) ? (
        <ProgressSkeleton />
      ) : summary.error || timeline.error ? (
        <Card>
          <ErrorState
            error={summary.error ?? timeline.error}
            onRetry={() => {
              void summary.refetch();
              void timeline.refetch();
            }}
          />
        </Card>
      ) : noActivity ? (
        <Card>
          <EmptyState title={t('profile.noActivityTitle')} body={t('profile.noActivityBody')} />
        </Card>
      ) : (
        s &&
        tl && (
          <>
            <div className={cx('space-y-9 transition-opacity duration-(--dur-ui)', timeline.isFetching && 'opacity-60')}>
              <StatBand timeline={tl} />
              <AllTime summary={s} />
              <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
                <ChartCard title={t('progress.consistency')} desc={t('progress.consistencyDesc')}>
                  <ConsistencyHeatmap timeline={tl} today={s.today} />
                </ChartCard>
                <ChartCard
                  title={t(isWeekly(tl) ? 'progress.weekly' : 'progress.daily')}
                  desc={t(isWeekly(tl) ? 'progress.weeklyDesc' : 'progress.dailyDesc')}
                >
                  <DailyRepsChart timeline={tl} today={s.today} />
                </ChartCard>
              </div>
              <Split timeline={tl} exercises={exercises.data} />
              {hasSessions && <TimedBlock stats={timed.data!} today={s.today} />}
            </div>
            <Section title={t('profile.exerciseHistory')}>
              <ExerciseTable query={exercises} />
            </Section>
            <Section title={t('profile.activity')} subtitle={t('profile.activityDesc')}>
              <HistoryTable today={s.today} />
            </Section>
            <Section title={t('entries.title')} subtitle={t('entries.desc')}>
              <EntriesTable />
            </Section>
            {hasSessions && (
              <Section title={t('timed.sessionsTitle')} subtitle={t('timed.sessionsDesc')}>
                <SessionsTable />
              </Section>
            )}
          </>
        )
      )}
    </div>
  );
}

/** Stat band (§7.3), computed from the selected range: total, active days, average per active day, best day. */
function StatBand({ timeline }: { timeline: Timeline }) {
  const { t, formatNumber, lang } = useI18n();
  const days = timeline.days;
  const best = days.reduce<Timeline['days'][number] | null>((b, d) => (d.total > 0 && (!b || d.total > b.total) ? d : b), null);
  const small = 'font-display ms-1.5 text-[0.45em] font-light text-primary italic';
  return (
    <StatGrid className="grid-cols-2 lg:grid-cols-4">
      <StatTile label={t('progress.totalReps')} value={formatNumber(timeline.totals.reps)} />
      <StatTile
        label={t('progress.activeDays')}
        value={
          <>
            {formatNumber(timeline.totals.activeDays)}
            <span className={small}>/{formatNumber(days.length)}</span>
          </>
        }
      />
      <StatTile label={t('progress.avgActive')} value={formatNumber(Math.round(timeline.totals.activeDayAverage))} />
      <StatTile
        label={t('progress.bestDay')}
        value={
          best ? (
            <>
              {formatNumber(best.total)}
              <span className={small}>
                {new Intl.DateTimeFormat(lang === 'ar' ? 'ar-u-nu-latn' : 'en-US', {
                  timeZone: 'UTC',
                  month: 'short',
                  day: 'numeric',
                }).format(new Date(`${best.date}T00:00:00Z`))}
              </span>
            </>
          ) : (
            '—'
          )
        }
      />
    </StatGrid>
  );
}

/** Timed workouts in the selected range: kept apart from repetitions, in units of time. */
function TimedBlock({ stats, today }: { stats: import('../api/types').TimedStats; today: string }) {
  const { t, lang, formatNumber } = useI18n();
  const x = stats.summary;
  const d = (n: number) => <DurationValue text={formatDuration(n, lang)} />;
  return (
    <section aria-labelledby="timed-title" className="space-y-6" data-testid="timed-stats">
      <div>
        <SectionTitle id="timed-title">{t('timed.title')}</SectionTitle>
        <p className="-mt-2 text-[15px] text-ink-2">{t('timed.desc')}</p>
      </div>
      {/* Goals achieved counts days on which an exercise's own goal was met; total = counted + extra. */}
      <StatGrid className="grid-cols-2 lg:grid-cols-4">
        <StatTile label={t('timed.total')} value={d(x.totalSeconds)} />
        <StatTile label={t('stats.countedTime')} value={d(x.countedSeconds ?? 0)} />
        <StatTile label={t('stats.extraTime')} value={d(x.extraSeconds)} />
        <StatTile label={t('timed.achieved')} value={formatNumber(x.goalsAchieved)} />
        <StatTile label={t('timed.sessions')} value={formatNumber(x.sessions)} />
        <StatTile label={t('stats.extraSessions')} value={formatNumber(x.extraSessions ?? 0)} />
        <StatTile label={t('timed.average')} value={x.sessions ? d(x.averageSeconds) : '—'} />
        <StatTile label={t('timed.best')} value={x.bestSeconds ? d(x.bestSeconds) : '—'} />
      </StatGrid>
      <ChartCard title={t('timed.chartTitle')} desc={t('timed.chartDesc')}>
        <DailyTimeChart days={stats.days} today={today} />
      </ChartCard>
      {stats.exercises.length > 0 && (
        <Card flush className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className={tableHead}>
                <tr>
                  <th className={th}>{t('profile.exercise')}</th>
                  <th className={cx(th, 'text-end')}>{t('timed.goal')}</th>
                  <th className={cx(th, 'text-end')}>{t('timed.total')}</th>
                  <th className={cx(th, 'text-end')}>{t('timed.sessions')}</th>
                  <th className={cx(th, 'text-end')}>{t('timed.best')}</th>
                  <th className={cx(th, 'text-end')}>{t('timed.achieved')}</th>
                  <th className={cx(th, 'text-end')}>{t('stats.extraTime')}</th>
                </tr>
              </thead>
              <tbody>
                {stats.exercises.map((e) => (
                  <tr key={e.exerciseId} className={tableRow}>
                    <td className={td}>
                      <div className="flex items-center gap-2">
                        <ExerciseIcon icon={e.icon} size="sm" />
                        <span className="text-ink">{e.name}</span>
                        {e.status !== 'ACTIVE' && exerciseStatusBadge(e.status, t)}
                      </div>
                    </td>
                    <td className={cx(td, 'text-end text-ink-2')}>{e.currentTargetSeconds ? formatDuration(e.currentTargetSeconds, lang) : '—'}</td>
                    <td className={cx(td, 'text-end text-ink')}>{formatDuration(e.totalSeconds, lang)}</td>
                    <td className={cx(td, 'num text-end text-ink')}>{formatNumber(e.sessions)}</td>
                    <td className={cx(td, 'text-end text-ink')}>{e.bestSeconds ? formatDuration(e.bestSeconds, lang) : '—'}</td>
                    <td className={cx(td, 'num text-end text-ink')}>{formatNumber(e.goalsAchieved)}</td>
                    <td className={cx(td, 'text-end text-ink')}>{e.extraSeconds ? formatDuration(e.extraSeconds, lang) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </section>
  );
}

/** "21 min 20 s" as a big figure: numbers large, units small, each number kept with its unit. */
function DurationValue({ text }: { text: string }) {
  const pairs = text.match(/\S+ \S+/g) ?? [text];
  return (
    <>
      {pairs.map((p, i) => {
        const [n, unit] = p.split(' ');
        return (
          <span key={i} className="whitespace-nowrap">
            {i > 0 && ' '}
            {n}{' '}
            <span className="text-[0.45em] font-medium text-ink-2">{unit}</span>
          </span>
        );
      })}
    </>
  );
}

/** Every timed session, newest first; a wrong one can be deleted. */
function SessionsTable() {
  const { t, lang, formatDay, formatDateTime, errorMessage } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [deleting, setDeleting] = useState<SessionEntry | null>(null);
  const q = useQuery({
    queryKey: ['sessions', 'list', page],
    queryFn: () => repo.sessions(page, 15),
    placeholderData: keepPreviousData,
  });
  const remove = useMutation({
    mutationFn: (id: string) => repo.deleteSession(id),
    onSuccess: async () => {
      setDeleting(null);
      toast.success(t('timer.sessionDeleted'));
      await invalidateLogData(qc);
    },
    onError: (err) => {
      setDeleting(null);
      toast.error(errorMessage(err));
      void invalidateLogData(qc);
    },
  });
  const totalPages = q.data?.totalPages;
  if (totalPages && page > totalPages) setPage(totalPages);

  if (q.isPending) return <Skeleton className="h-40 rounded-[28px]" />;
  if (q.error)
    return (
      <Card>
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </Card>
    );
  if (!q.data.items.length)
    return (
      <Card>
        <EmptyState title={t('timer.noSessions')} />
      </Card>
    );
  return (
    <Card flush className="overflow-hidden">
      <div className={cx('overflow-x-auto', q.isFetching && 'opacity-70')}>
        <table className="w-full">
          <thead className={tableHead}>
            <tr>
              <th className={th}>{t('past.date')}</th>
              <th className={th}>{t('profile.exercise')}</th>
              <th className={cx(th, 'text-end')}>{t('timer.target')}</th>
              <th className={cx(th, 'text-end')}>{t('timer.actual')}</th>
              <th className={th}>{t('timer.result')}</th>
              <th className={cx(th, 'text-end')}>
                <span className="sr-only">{t('common.delete')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {q.data.items.map((e) => (
              <tr key={e.id} data-session-id={e.id} className={tableRow}>
                <td className={td}>
                  <div className="text-ink">{formatDay(e.date)}</div>
                  <div className="text-[11px] text-muted">{formatDateTime(e.startedAt)}</div>
                </td>
                <td className={td}>
                  <div className="flex items-center gap-2">
                    <ExerciseIcon icon={e.icon} size="sm" />
                    <span className="text-ink">{e.exerciseName}</span>
                    <SyncBadge pending={e.pending} conflict={e.conflict} />
                  </div>
                </td>
                <td className={cx(td, 'text-end text-ink-2')}>{formatDuration(e.targetSeconds, lang)}</td>
                <td className={cx(td, 'text-end text-ink')}>{formatDuration(e.durationSeconds, lang)}</td>
                <td className={td}>
                  {/* A session started after the day's goal was met is an extra session, kept and counted as extra. */}
                  {e.split?.extraEntry ? (
                    <ExtraBadge split={e.split} session format={formatGoalTime} />
                  ) : (
                    <div className="flex flex-wrap gap-1">
                      <Badge tone={e.goalAchieved ? 'success' : 'neutral'}>
                        {e.goalAchieved ? t('timer.statusAchieved') : t('timer.statusNotAchieved')}
                      </Badge>
                      <ExtraBadge split={e.split} session format={formatGoalTime} />
                    </div>
                  )}
                </td>
                <td className={cx(td, 'text-end')}>
                  <IconButton
                    size="sm"
                    label={`${t('common.delete')}: ${e.exerciseName} ${formatDay(e.date)}`}
                    onClick={() => setDeleting(e)}
                    className="hover:bg-danger-bg hover:text-danger"
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </IconButton>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pagination page={q.data.page} totalPages={q.data.totalPages} onChange={setPage} />
      <ConfirmDialog
        open={!!deleting}
        onClose={() => !remove.isPending && setDeleting(null)}
        title={t('timer.deleteSessionTitle')}
        body={deleting ? t('timer.deleteSessionBody', { time: formatDuration(deleting.durationSeconds, lang) }) : ''}
        confirmLabel={t('common.delete')}
        loading={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
      />
    </Card>
  );
}

/** The all-time figures the old summary boxes showed, kept as one quiet line under the band. */
function AllTime({ summary: s }: { summary: Summary }) {
  const { t, formatDay, formatNumber } = useI18n();
  const items: [string, string][] = [
    [t('profile.totalReps'), formatNumber(s.totalReps)],
    [t('profile.goals'), formatNumber(s.goalsCompleted)],
    [t('profile.exercisesPracticed'), formatNumber(s.exercisesPracticed)],
    [t('profile.streak'), `${formatNumber(s.currentStreak)} (${t('profile.bestStreak', { n: formatNumber(s.bestStreak) })})`],
    [t('profile.lastPracticed'), s.lastActiveDay ? formatDay(s.lastActiveDay) : '—'],
  ];
  return (
    <section aria-label={t('progress.allTime')} className="-mt-3 flex flex-wrap items-baseline gap-x-6 gap-y-2 text-[13px] text-ink-2">
      <span className="text-xs font-bold tracking-[0.1em] text-muted uppercase">{t('progress.allTime')}</span>
      <dl className="contents">
        {items.map(([label, value]) => (
          <div key={label} className="flex items-baseline gap-1.5">
            <dt>{label}:</dt>
            <dd className="num font-semibold text-ink">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Split({ timeline, exercises }: { timeline: Timeline; exercises: ExerciseStat[] | undefined }) {
  const { t } = useI18n();
  const series = useSeriesAssignment(exercises);
  return (
    <ChartCard title={t('progress.split')} desc={t('progress.splitDesc')}>
      <SplitBar timeline={timeline} series={series} />
    </ChartCard>
  );
}

function ChartCard({ title, desc, children }: { title: string; desc: string; children: ReactNode }) {
  return (
    <Card className="min-w-0">
      <CardTitle>{title}</CardTitle>
      <p className="mt-1.5 mb-6 text-[15px] text-ink-2">{desc}</p>
      {children}
    </Card>
  );
}

function Section({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <section>
      <SectionTitle>{title}</SectionTitle>
      {subtitle && <p className="-mt-2 mb-4 text-[15px] text-ink-2">{subtitle}</p>}
      {children}
    </section>
  );
}

function ProgressSkeleton() {
  return (
    <div className="space-y-9" aria-hidden>
      <Skeleton className="h-36" />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <Skeleton className="h-[30rem] rounded-[28px]" />
        <Skeleton className="h-[30rem] rounded-[28px]" />
      </div>
      <Skeleton className="h-64 rounded-[28px]" />
    </div>
  );
}

function exerciseStatusBadge(status: ExerciseStat['status'], t: (k: MessageKey) => string) {
  if (status === 'DELETED') return <Badge tone="neutral">{t('profile.statusDeleted')}</Badge>;
  if (status === 'ARCHIVED') return <Badge tone="neutral">{t('profile.statusArchived')}</Badge>;
  if (status === 'INACTIVE') return <Badge tone="warning">{t('profile.statusInactive')}</Badge>;
  return null;
}

const td = cx(cellTd, 'whitespace-nowrap');

function ExerciseTable({
  query,
}: {
  query: {
    data?: ExerciseStat[];
    isPending: boolean;
    error: unknown;
    refetch: () => unknown;
  };
}) {
  const { t, formatDay, formatNumber } = useI18n();
  if (query.isPending) return <Skeleton className="h-48 rounded-[28px]" />;
  if (query.error)
    return (
      <Card>
        <ErrorState error={query.error} onRetry={() => query.refetch()} />
      </Card>
    );
  const items = query.data ?? [];
  return (
    <Card flush className="overflow-hidden">
      <div className="relative overflow-x-auto">
        <table className="w-full">
          <thead className={tableHead}>
            <tr>
              <th className={th}>{t('profile.exercise')}</th>
              <th className={cx(th, 'text-end')}>{t('profile.total')}</th>
              <th className={cx(th, 'text-end')}>{t('profile.avgPerDay')}</th>
              <th className={cx(th, 'text-end')}>{t('profile.daysPracticed')}</th>
              <th className={cx(th, 'text-end')}>{t('profile.goalsMet')}</th>
              <th className={th}>{t('profile.lastPracticed')}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((e) => (
              <tr key={e.exerciseId} className={tableRow}>
                <td className={td}>
                  <div className="flex items-center gap-2.5">
                    <ExerciseIcon icon={e.icon} size="sm" />
                    <span className="font-medium text-ink">{e.name}</span>
                    {exerciseStatusBadge(e.status, t)}
                  </div>
                </td>
                <td className={cx(td, 'num font-display text-end text-[17px] text-ink')}>{formatNumber(e.totalReps)}</td>
                <td className={cx(td, 'num text-end text-ink-2')}>{formatNumber(e.averagePerDay)}</td>
                <td className={cx(td, 'num text-end text-ink-2')}>{formatNumber(e.daysPracticed)}</td>
                <td className={cx(td, 'num text-end text-ink-2')}>{formatNumber(e.goalsCompleted)}</td>
                <td className={cx(td, 'text-ink-2')}>{formatDay(e.lastPracticed)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function HistoryTable({ today }: { today: string }) {
  const { t, formatDay, formatNumber } = useI18n();
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: ['stats', 'history', page],
    queryFn: () => repo.history(page, 15),
    placeholderData: keepPreviousData,
  });
  if (q.isPending) return <Skeleton className="h-64 rounded-[28px]" />;
  if (q.error)
    return (
      <Card>
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </Card>
    );

  return (
    <Card flush className="overflow-hidden">
      <div className={cx('relative overflow-x-auto', q.isFetching && 'opacity-70')}>
        <table className="w-full">
          <thead className={tableHead}>
            <tr>
              <th className={th}>{t('profile.date')}</th>
              <th className={th}>{t('profile.exercise')}</th>
              <th className={cx(th, 'text-end')}>{t('profile.completedReps')}</th>
              <th className={cx(th, 'text-end')}>{t('profile.target')}</th>
              <th className={cx(th, 'text-end')}>{t('profile.entries')}</th>
              <th className={th}>{t('profile.status')}</th>
            </tr>
          </thead>
          <tbody>
            {q.data.items.map((h) => (
              <tr key={`${h.date}-${h.exerciseId}`} className={tableRow}>
                <td className={cx(td, 'text-ink-2')}>{formatDay(h.date)}</td>
                <td className={td}>
                  <div className="flex items-center gap-2">
                    <ExerciseIcon icon={h.icon} size="sm" />
                    <span className="text-ink">{h.exerciseName}</span>
                  </div>
                </td>
                <td className={cx(td, 'num font-display text-end text-[17px] text-ink')}>{formatNumber(h.reps)}</td>
                <td className={cx(td, 'num text-end text-ink-2')}>{h.target != null ? formatNumber(h.target) : '—'}</td>
                <td className={cx(td, 'num text-end text-ink-2')}>{formatNumber(h.logs)}</td>
                <td className={td}>
                  {h.completed ? (
                    <div className="flex flex-wrap gap-1">
                      <Badge tone="success">{t('dash.statusCompleted')}</Badge>
                      {!!h.extra && <Badge tone="achievement">{t('goals.partExtra', { n: formatNumber(h.extra) })}</Badge>}
                    </div>
                  ) : h.date === today ? (
                    <Badge tone="accent">{t('dash.statusInProgress')}</Badge>
                  ) : (
                    <Badge tone="neutral">{t('profile.belowTarget')}</Badge>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pagination page={q.data.page} totalPages={q.data.totalPages} onChange={setPage} />
    </Card>
  );
}

/** Every individual entry on its workout day, newest first. Any of them can be corrected or deleted. */
function EntriesTable() {
  const { t, formatDay, formatDateTime, formatNumber, errorMessage } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<LogEntry | null>(null);
  const [deleting, setDeleting] = useState<LogEntry | null>(null);
  const q = useQuery({
    queryKey: ['logs', 'list', page],
    queryFn: () => repo.logs(page, 15),
    placeholderData: keepPreviousData,
  });

  const remove = useMutation({
    mutationFn: (id: string) => repo.deleteLog(id),
    onSuccess: async () => {
      setDeleting(null);
      toast.success(t('log.deleted'));
      await invalidateLogData(qc);
    },
    onError: (err) => {
      setDeleting(null);
      toast.error(errorMessage(err));
      void invalidateLogData(qc);
    },
  });

  // Deleting the last entry of the last page would otherwise leave an empty page.
  const totalPages = q.data?.totalPages;
  if (totalPages && page > totalPages) setPage(totalPages);

  if (q.isPending) return <Skeleton className="h-64 rounded-[28px]" />;
  if (q.error)
    return (
      <Card>
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </Card>
    );
  if (!q.data.items.length)
    return (
      <Card>
        <EmptyState title={t('entries.empty')} />
      </Card>
    );

  return (
    <Card flush className="overflow-hidden">
      <div className={cx('relative overflow-x-auto', q.isFetching && 'opacity-70')}>
        <table className="w-full">
          <thead className={tableHead}>
            <tr>
              <th className={th}>{t('past.date')}</th>
              <th className={th}>{t('profile.exercise')}</th>
              <th className={cx(th, 'text-end')}>{t('profile.completedReps')}</th>
              <th className={th}>{t('log.note')}</th>
              <th className={cx(th, 'text-end')}>
                <span className="sr-only">{t('common.edit')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {q.data.items.map((e) => {
              const edited = Date.parse(e.updatedAt) - Date.parse(e.createdAt) > 1000;
              return (
                <tr key={e.id} data-entry-id={e.id} className={tableRow}>
                  <td className={td}>
                    <div className="text-ink">{formatDay(e.date)}</div>
                    {/* Audit details, kept quiet: when it was typed in, and whether it was changed since. */}
                    <div className="text-[11px] text-muted">
                      {t('entries.enteredAt', {
                        date: formatDateTime(e.createdAt),
                      })}
                      {edited && ` · ${t('entries.edited', { date: formatDateTime(e.updatedAt) })}`}
                    </div>
                  </td>
                  <td className={td}>
                    <div className="flex items-center gap-2">
                      <ExerciseIcon icon={e.icon} size="sm" />
                      <span className="text-ink">{e.exerciseName}</span>
                      {e.entryType === 'BACKDATED' && (
                        <Badge tone="neutral" icon={false}>
                          {t('entries.backdated')}
                        </Badge>
                      )}
                      <SyncBadge pending={e.pending} conflict={e.conflict} />
                    </div>
                  </td>
                  <td className={cx(td, 'text-end')}>
                    <div className="inline-flex items-center gap-2">
                      <ExtraBadge split={e.split} format={formatNumber} />
                      <span className="num font-display text-[17px] text-ink">{formatNumber(e.reps)}</span>
                    </div>
                  </td>
                  <td className={cx(td, 'max-w-56 truncate text-ink-2')} dir="auto" title={e.note ?? undefined}>
                    {e.note ?? '—'}
                  </td>
                  <td className={cx(td, 'text-end')}>
                    <div className="inline-flex gap-1">
                      <IconButton
                        size="sm"
                        label={`${t('log.edit')}: ${e.exerciseName} ${formatDay(e.date)}`}
                        onClick={() => setEditing(e)}
                      >
                        <Pencil className="size-4" aria-hidden />
                      </IconButton>
                      <IconButton
                        size="sm"
                        label={`${t('common.delete')}: ${e.exerciseName} ${formatDay(e.date)}`}
                        onClick={() => setDeleting(e)}
                        className="hover:bg-danger-bg hover:text-danger"
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </IconButton>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Pagination page={q.data.page} totalPages={q.data.totalPages} onChange={setPage} />

      <PastWorkoutDialog mode="edit" open={!!editing} entry={editing} onClose={() => setEditing(null)} />

      <ConfirmDialog
        open={!!deleting}
        onClose={() => !remove.isPending && setDeleting(null)}
        title={t('entries.confirmTitle')}
        body={
          deleting
            ? t('entries.confirmBody', {
                reps: formatNumber(deleting.reps),
                name: deleting.exerciseName,
                date: formatDay(deleting.date),
              })
            : ''
        }
        confirmLabel={t('common.delete')}
        loading={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
      />
    </Card>
  );
}
