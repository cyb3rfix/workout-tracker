import { CircleCheck, CircleDashed, Hourglass, Sparkles } from 'lucide-react';
import type { Dashboard, DashboardExercise, EntrySplit, GoalProgress, GoalTotals } from '../api/types';
import { useI18n } from '../i18n/I18nProvider';
import { formatGoalTime } from '../lib/duration';
import type { GoalState } from '../lib/progress';
import { ExerciseIcon } from './ExerciseIcon';
import { Badge, SectionTitle, cx } from './ui';

const STATE = {
  NOT_STARTED: { key: 'goals.stateNotStarted', tone: 'neutral', Icon: CircleDashed },
  IN_PROGRESS: { key: 'goals.stateInProgress', tone: 'accent', Icon: Hourglass },
  COMPLETED: { key: 'goals.stateCompleted', tone: 'success', Icon: CircleCheck },
  EXTRA: { key: 'goals.stateExtra', tone: 'achievement', Icon: Sparkles },
} as const;

/** The state of one exercise's daily goal: always an icon and a word, never colour alone. */
export function GoalStateBadge({ state }: { state: GoalState }) {
  const { t } = useI18n();
  const s = STATE[state];
  return (
    <Badge tone={s.tone === 'achievement' ? 'success' : s.tone} className="gap-1.5">
      <s.Icon className="size-3.5" aria-hidden />
      {t(s.key)}
    </Badge>
  );
}

/** Marks an entry or session that went (partly) beyond the day's goal. */
export function ExtraBadge({ split, session, format }: { split?: EntrySplit | null; session?: boolean; format: (n: number) => string }) {
  const { t } = useI18n();
  if (!split || split.extra <= 0) return null;
  return (
    <Badge tone="achievement" className="px-2 py-[3px]">
      <span data-testid="extra-badge">
        {split.extraEntry ? t(session ? 'goals.extraSession' : 'goals.extraEntry') : t('goals.partExtra', { n: format(split.extra) })}
      </span>
    </Badge>
  );
}

/** Today's goals, repetitions and time kept apart: required, completed (counted), extra and remaining. */
export function DailyGoals({ data }: { data: Dashboard }) {
  const { t } = useI18n();
  const reps = data.exercises.filter((e) => e.goalType !== 'DURATION');
  const timed = data.exercises.filter((e) => e.goalType === 'DURATION');
  if (!data.summary.reps || !data.summary.time) return null;
  const both = reps.length > 0 && timed.length > 0;
  return (
    <section aria-labelledby="dash-goals" data-testid="daily-goals">
      <SectionTitle id="dash-goals">{t('goals.title')}</SectionTitle>
      <div className={cx('grid gap-5', both && 'lg:grid-cols-2')}>
        {reps.length > 0 && <GoalCard unit="reps" totals={data.summary.reps} items={reps} paired={both} />}
        {timed.length > 0 && <GoalCard unit="time" totals={data.summary.time} items={timed} paired={both} />}
      </div>
    </section>
  );
}

/** `paired`: shown beside the other card on wide screens, where four figures in a row would be cut short. */
function GoalCard({ unit, totals, items, paired }: { unit: 'reps' | 'time'; totals: GoalTotals; items: DashboardExercise[]; paired: boolean }) {
  const { t, formatNumber } = useI18n();
  const fmt = unit === 'time' ? formatGoalTime : formatNumber;
  const k = unit === 'time' ? 'Time' : 'Reps';
  const figures = [
    { key: 'required', label: t(`goals.required${k}`), short: t('goals.required'), value: totals.required },
    { key: 'counted', label: t(`goals.counted${k}`), short: t('goals.counted'), value: totals.counted },
    { key: 'extra', label: t(`goals.extra${k}`), short: t('goals.extra'), value: totals.extra },
    { key: 'remaining', label: t(`goals.remaining${k}`), short: t('goals.remaining'), value: totals.remaining },
  ] as const;
  return (
    <div className="min-w-0 rounded-[28px] border border-border bg-surface p-5 sm:p-7" data-testid={`goals-${unit}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="text-[17px] font-semibold text-ink">{t(unit === 'time' ? 'goals.time' : 'goals.reps')}</h3>
        <p className="text-[13px] text-ink-2">
          {t('goals.exercisesDone', { done: formatNumber(totals.completed), total: formatNumber(totals.exercises) })}
        </p>
      </div>
      <dl className={cx('mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4', paired && 'lg:grid-cols-2')}>
        {figures.map((f) => (
          <div key={f.key} className="min-w-0 rounded-[16px] bg-surface-2 px-3 py-2.5" data-testid={`goal-${unit}-${f.key}`}>
            <dt className="truncate text-[12px] text-ink-2" title={f.label}>
              <span className="sr-only">{f.label}</span>
              <span aria-hidden>{f.short}</span>
            </dt>
            <dd className={cx('num mt-1 text-[1.375rem] font-semibold text-ink', f.key === 'extra' && f.value > 0 && 'text-primary')} dir="ltr">
              {f.key === 'extra' && f.value > 0 ? '+' : ''}
              {fmt(f.value)}
            </dd>
          </div>
        ))}
      </dl>
      <details className="group mt-4">
        <summary className="cursor-pointer text-[13px] font-semibold text-primary select-none">{t('goals.details')}</summary>
        <ul className="mt-3 divide-y divide-border">
          {items.map((e) => (
            <GoalLine key={e.id} ex={e} g={e.goal} fmt={fmt} k={k} />
          ))}
        </ul>
      </details>
    </div>
  );
}

function GoalLine({ ex, g, fmt, k }: { ex: DashboardExercise; g: GoalProgress; fmt: (n: number) => string; k: 'Reps' | 'Time' }) {
  const { t } = useI18n();
  const cells = [
    [t('goals.target'), g.required],
    [t(`goals.actual${k}`), g.actual],
    [t(`goals.counted${k}`), g.counted],
    [t(`goals.extra${k}`), g.extra],
    [t(`goals.remaining${k}`), g.remaining],
  ] as const;
  return (
    <li className="py-3" data-testid="goal-line">
      <div className="flex flex-wrap items-center gap-2">
        <ExerciseIcon icon={ex.icon} size="sm" />
        <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-ink">{ex.name}</span>
        <GoalStateBadge state={g.state} />
      </div>
      <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
        {cells.map(([label, v]) => (
          <div key={label} className="flex gap-1.5">
            <dt className="text-ink-2">{label}</dt>
            <dd className="num font-semibold text-ink" dir="ltr">
              {fmt(v)}
            </dd>
          </div>
        ))}
      </dl>
    </li>
  );
}
