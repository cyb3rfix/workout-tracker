import { useEffect, useMemo, useRef, useState } from 'react';
import { Bar, BarChart, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { ExerciseStat, Timeline } from '../api/types';
import { useI18n } from '../i18n/I18nProvider';
import { useChartColors } from '../lib/chartColors';
import { useChartMotion } from '../lib/motion';
import { cx } from './ui';

/** Named series slots (§3: chart-1..3, then scale-4); any further exercise folds into "Other". */
const SLOT_BG = ['bg-chart-1', 'bg-chart-2', 'bg-chart-3', 'bg-scale-4'];
const OTHER_BG = 'bg-muted';
const OTHER = '__other';

/**
 * Colour follows the exercise, never its rank in the current range: slots are assigned once from the
 * all-time exercise list (most reps first, then name), so switching the range never repaints a series.
 */
export function useSeriesAssignment(allExercises: ExerciseStat[] | undefined) {
  return useMemo(() => {
    const ordered = [...(allExercises ?? [])].sort(
      (a, b) => b.totalReps - a.totalReps || a.name.localeCompare(b.name) || a.exerciseId.localeCompare(b.exerciseId),
    );
    const slot = new Map<string, number>();
    ordered.slice(0, SLOT_BG.length).forEach((e, i) => slot.set(e.exerciseId, i));
    return {
      slot,
      classOf: (id: string) => (slot.has(id) ? SLOT_BG[slot.get(id)!] : OTHER_BG),
    };
  }, [allExercises]);
}

function locale(lang: string) {
  return lang === 'ar' ? 'ar-u-nu-latn' : 'en-US';
}

function shortDay(day: string, loc: string) {
  return new Intl.DateTimeFormat(loc, {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
  }).format(new Date(`${day}T00:00:00Z`));
}

function addDays(day: string, n: number) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 0 = Saturday … 6 = Friday (the week starts on Saturday, §6). */
function weekdayFromSaturday(day: string) {
  return (new Date(`${day}T00:00:00Z`).getUTCDay() + 1) % 7;
}

const LEVEL_BG = ['bg-scale-1', 'bg-scale-2', 'bg-scale-3', 'bg-scale-4', 'bg-scale-5'];

/** 0 reps → scale-1; otherwise quarters of the busiest day in range → scale-2..5. */
function level(v: number, max: number) {
  if (v <= 0 || max <= 0) return 0;
  return 1 + Math.min(3, Math.floor((v / max) * 4 - 1e-9));
}

/** Up to six weeks reads as a calendar with day numbers; longer ranges switch to compact week columns. */
const CALENDAR_MAX_DAYS = 42;

/** Consistency heatmap (§6): one square per day, coloured by reps; today on scale-5; future days dashed. */
export function ConsistencyHeatmap({ timeline, today }: { timeline: Timeline; today: string }) {
  const { t, lang, formatDay, formatNumber } = useI18n();
  const loc = locale(lang);
  const totals = useMemo(() => new Map(timeline.days.map((d) => [d.date, d.total])), [timeline]);
  const max = Math.max(0, ...timeline.days.map((d) => d.total));
  const from = timeline.days[0]?.date ?? timeline.from;
  const to = timeline.to;
  // Whole weeks, Saturday to Friday, around the range.
  const start = addDays(from, -weekdayFromSaturday(from));
  const end = addDays(to, 6 - weekdayFromSaturday(to));
  const cells: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) cells.push(d);
  const calendar = timeline.days.length <= CALENDAR_MAX_DAYS;
  const weekdays = cells.slice(0, 7).map((d) =>
    new Intl.DateTimeFormat(loc, {
      timeZone: 'UTC',
      weekday: lang === 'ar' ? 'narrow' : 'short',
    })
      .format(new Date(`${d}T00:00:00Z`))
      .slice(0, lang === 'ar' ? undefined : 2),
  );

  const describe = (d: string) => {
    const v = totals.get(d) ?? 0;
    return v > 0
      ? t('progress.dayReps', {
          date: formatDay(d, 'long'),
          n: formatNumber(v),
        })
      : t('progress.noReps', { date: formatDay(d, 'long') });
  };

  const cell = (d: string, big: boolean) => {
    if (d < from) return <li key={d} aria-hidden />;
    const future = d > to;
    const isToday = d === today;
    const lv = isToday ? 4 : level(totals.get(d) ?? 0, max);
    return (
      <li
        key={d}
        title={future ? undefined : describe(d)}
        aria-label={future ? undefined : describe(d)}
        aria-hidden={future || undefined}
        className={cx(
          'flex aspect-square items-center justify-center',
          big ? 'rounded-[10px] text-[13px] font-medium sm:text-sm' : 'size-3.5 rounded-[4px]',
          future ? 'border border-dashed border-border-strong text-muted' : LEVEL_BG[lv],
          !future && (lv >= 3 ? 'text-bg' : 'text-ink-2'),
          isToday && 'font-bold',
        )}
      >
        {big && <span className="num">{formatNumber(Number(d.slice(8)))}</span>}
      </li>
    );
  };

  // Long ranges: start at the latest weeks, like a calendar opened on today.
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const toEnd = () => {
      el.scrollLeft = getComputedStyle(el).direction === 'rtl' ? -el.scrollWidth : el.scrollWidth;
    };
    toEnd();
    const ro = new ResizeObserver(toEnd);
    ro.observe(el);
    return () => ro.disconnect();
  }, [calendar, timeline]);

  return (
    <div>
      {calendar ? (
        <>
          <div aria-hidden className="mb-2 grid grid-cols-7 gap-1.5 text-center text-xs font-semibold text-ink-2 sm:gap-2">
            {weekdays.map((w, i) => (
              <span key={i}>{w}</span>
            ))}
          </div>
          <ol className="grid grid-cols-7 gap-1.5 sm:gap-2">{cells.map((d) => cell(d, true))}</ol>
        </>
      ) : (
        <div className="flex gap-2">
          <div aria-hidden className="grid shrink-0 grid-rows-7 gap-1 text-[10px] leading-[14px] text-ink-2">
            {weekdays.map((w, i) => (
              <span key={i}>{i % 2 === 0 ? w : ''}</span>
            ))}
          </div>
          <div ref={scroller} className="min-w-0 overflow-x-auto pb-1">
            <ol className="grid w-max grid-flow-col grid-rows-7 gap-1">{cells.map((d) => cell(d, false))}</ol>
          </div>
        </div>
      )}
      <div aria-hidden className="mt-5 flex items-center gap-1.5 text-[13px] text-ink-2">
        <span className="me-1">{t('progress.less')}</span>
        {LEVEL_BG.map((c) => (
          <span key={c} className={cx('size-3.5 rounded-[4px]', c)} />
        ))}
        <span className="ms-1">{t('progress.more')}</span>
      </div>
    </div>
  );
}

interface Point {
  date: string;
  end: string;
  total: number;
}

interface TipProps {
  active?: boolean;
  payload?: readonly { payload?: Point }[];
}

function DayTooltip({ active, payload }: TipProps) {
  const { t, formatDay, formatNumber } = useI18n();
  const p = payload?.[0]?.payload;
  if (!active || !p) return null;
  const date = p.end === p.date ? formatDay(p.date, 'long') : `${formatDay(p.date)} – ${formatDay(p.end)}`;
  return (
    <div className="rounded-[14px] bg-ink px-3.5 py-2 text-[13px] text-on-ink shadow-pop">
      {p.total > 0 ? t('progress.dayReps', { date, n: formatNumber(p.total) }) : t('progress.noReps', { date })}
    </div>
  );
}

/** Past ~three months daily bars get thinner than a pixel, so longer ranges are drawn as weekly totals. */
const DAILY_MAX_DAYS = 92;

export const isWeekly = (timeline: Timeline) => timeline.days.length > DAILY_MAX_DAYS;

/** Groups days into 7-day buckets that end on the last day of the range, so the newest bar is a full week. */
function toPoints(days: Pick<Timeline['days'][number], 'date' | 'total'>[]): {
  points: Point[];
  weekly: boolean;
} {
  if (days.length <= DAILY_MAX_DAYS)
    return {
      points: days.map((d) => ({ date: d.date, end: d.date, total: d.total })),
      weekly: false,
    };
  const points: Point[] = [];
  for (let i = days.length; i > 0; i -= 7) {
    const chunk = days.slice(Math.max(0, i - 7), i);
    points.unshift({
      date: chunk[0].date,
      end: chunk.at(-1)!.date,
      total: chunk.reduce((n, d) => n + d.total, 0),
    });
  }
  return { points, weekly: true };
}

/** True below the `sm` breakpoint, where five date ticks would collide. */
function useNarrow() {
  const query = '(max-width: 639px)';
  const [narrow, setNarrow] = useState(() => typeof matchMedia !== 'undefined' && matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}

/** Daily reps (§7.3): one bar per day, the busiest day labelled, a dashed line at the last-7-days average. */
export function DailyRepsChart({ timeline, today }: { timeline: Timeline; today: string }) {
  const { t, lang, dir, formatNumber } = useI18n();
  const c = useChartColors();
  const motion = useChartMotion();
  const loc = locale(lang);
  const { points: data, weekly } = useMemo(() => toPoints(timeline.days), [timeline]);
  // The dashed line: average of the last 7 days, or of the last 4 weeks once bars are weekly.
  const recent = data.slice(weekly ? -4 : -7);
  const avg = recent.length ? Math.round(recent.reduce((s, d) => s + d.total, 0) / recent.length) : 0;
  const maxIdx = data.reduce((m, d, i) => (d.total > data[m].total ? i : m), 0);
  // Five evenly spaced date ticks (three on phones), always including the last day.
  const narrow = useNarrow();
  const ticks = useMemo(() => {
    const n = narrow ? 3 : 5;
    if (data.length <= n) return data.map((d) => d.date);
    const step = (data.length - 1) / (n - 1);
    return Array.from({ length: n }, (_, i) => data[Math.round(i * step)].date);
  }, [data, narrow]);
  const rtl = dir === 'rtl';

  return (
    <div>
      <ul className="mb-4 flex flex-wrap gap-x-5 gap-y-1.5 text-[13px] text-ink-2">
        <li className="flex items-center gap-2">
          <span aria-hidden className="size-2.5 rounded-full bg-chart-1" />
          {t(weekly ? 'progress.weeklyReps' : 'progress.reps')}
        </li>
        <li className="flex items-center gap-2">
          <span aria-hidden className="w-4 border-t-2 border-dashed border-(--avg-line)" />
          {t(weekly ? 'progress.avg4w' : 'progress.avg7', {
            n: formatNumber(avg),
          })}
        </li>
      </ul>
      <div className="h-64 sm:h-72" dir="ltr">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 34, right: 4, left: 4, bottom: 0 }} barCategoryGap="22%">
            <XAxis
              dataKey="date"
              reversed={rtl}
              ticks={ticks}
              interval={0}
              tickLine={false}
              axisLine={false}
              tickMargin={12}
              tick={({
                x,
                y,
                payload,
                textAnchor,
              }: {
                x?: number | string;
                y?: number | string;
                payload?: { value: string };
                textAnchor?: string;
              }) =>
                payload && (
                  <text
                    x={x}
                    y={y}
                    dy={12}
                    textAnchor={
                      payload.value === ticks[0]
                        ? rtl
                          ? 'end'
                          : 'start'
                        : payload.value === ticks.at(-1)
                          ? rtl
                            ? 'start'
                            : 'end'
                          : (textAnchor as 'middle')
                    }
                    fontSize={12}
                    fill={payload.value === data.at(-1)?.date && data.at(-1)?.end === today ? c.primary : c['text-muted']}
                    fontWeight={payload.value === data.at(-1)?.date && data.at(-1)?.end === today ? 600 : 400}
                  >
                    {shortDay(payload.value, loc)}
                  </text>
                )
              }
            />
            <YAxis hide domain={[0, (m: number) => Math.max(m, avg, 1)]} />
            <Tooltip
              cursor={{ fill: c['surface-2'] }}
              isAnimationActive={false}
              content={(p) => <DayTooltip active={p.active} payload={p.payload as TipProps['payload']} />}
            />
            <Bar
              dataKey="total"
              name={t('progress.reps')}
              radius={[99, 99, 99, 99]}
              maxBarSize={14}
              minPointSize={4}
              {...motion}
              label={({ x, y, width, index }: { x?: number | string; y?: number | string; width?: number | string; index?: number }) =>
                index === maxIdx && data[maxIdx].total > 0 ? (
                  <text
                    key="max"
                    x={Number(x) + Number(width) / 2}
                    y={Number(y) - 12}
                    textAnchor={data.length > 1 && index === data.length - 1 ? (rtl ? 'start' : 'end') : 'middle'}
                    dx={data.length > 1 && index === data.length - 1 ? (rtl ? -Number(width) / 2 : Number(width) / 2) : 0}
                    fontFamily="var(--font-display)"
                    fontSize={26}
                    fill={c.primary}
                  >
                    {formatNumber(data[maxIdx].total)}
                  </text>
                ) : (
                  <g key={index} />
                )
              }
            >
              {data.map((d) => (
                <Cell key={d.date} fill={d.total > 0 ? c['chart-1'] : c['scale-1']} />
              ))}
            </Bar>
            {avg > 0 && <ReferenceLine y={avg} stroke={c['avg-line']} strokeWidth={2.5} strokeDasharray="7 7" ifOverflow="extendDomain" />}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/** "Where your reps went" (§7.3): one split bar plus a big legend with each exercise's reps and share. */
export function SplitBar({ timeline, series }: { timeline: Timeline; series: ReturnType<typeof useSeriesAssignment> }) {
  const { t, formatNumber } = useI18n();
  const parts = useMemo(() => {
    const sums = new Map<string, number>();
    for (const d of timeline.days) for (const [id, v] of Object.entries(d.byExercise)) sums.set(id, (sums.get(id) ?? 0) + v);
    const names = new Map(timeline.exercises.map((e) => [e.id, e.name]));
    const named: { id: string; name: string; reps: number; bg: string }[] = [];
    let other = 0;
    for (const [id, reps] of sums) {
      if (reps <= 0) continue;
      if (series.slot.has(id))
        named.push({
          id,
          name: names.get(id) ?? '—',
          reps,
          bg: series.classOf(id),
        });
      else other += reps;
    }
    named.sort((a, b) => b.reps - a.reps);
    if (other > 0)
      named.push({
        id: OTHER,
        name: t('progress.other'),
        reps: other,
        bg: OTHER_BG,
      });
    return named;
  }, [timeline, series, t]);
  const total = parts.reduce((s, p) => s + p.reps, 0);
  if (!total) return <p className="text-[15px] text-ink-2">{t('progress.rangeEmpty')}</p>;

  return (
    <div>
      <div aria-hidden className="flex h-7 gap-1.5">
        {parts.map((p) => (
          <span key={p.id} className={cx('min-w-2 rounded-full', p.bg)} style={{ flexGrow: p.reps, flexBasis: 0 }} />
        ))}
      </div>
      <ul className="mt-6 grid gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
        {parts.map((p) => (
          <li key={p.id} className="min-w-0">
            <span className="flex items-center gap-2 text-[15px] font-semibold text-ink">
              <span aria-hidden className={cx('size-2.5 shrink-0 rounded-full', p.bg)} />
              <span className="truncate">{p.name}</span>
            </span>
            <span className="mt-1 flex items-baseline gap-2.5">
              <span className="big-num text-[2.75rem] text-ink sm:text-[3.25rem]">{formatNumber(p.reps)}</span>
              <span className="font-display text-lg text-ink-2 italic">{formatNumber(Math.round((p.reps / total) * 100))}%</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Time trained per day (or per week on long ranges) for timed exercises. A chart of its own: seconds are never
 * drawn on the same axis as repetitions.
 */
export function DailyTimeChart({ days, today }: { days: { date: string; seconds: number }[]; today: string }) {
  const { t, lang, dir, formatDay } = useI18n();
  const c = useChartColors();
  const motion = useChartMotion();
  const { points: data, weekly } = useMemo(() => toPoints(days.map((d) => ({ date: d.date, total: d.seconds }))), [days]);
  const rtl = dir === 'rtl';
  const loc = locale(lang);
  const ticks = data.length <= 3 ? data.map((d) => d.date) : [data[0].date, data[Math.floor(data.length / 2)].date, data.at(-1)!.date];
  const fmt = (s: number) => {
    const m = Math.round(s / 60);
    return s < 60 ? `${s} ${lang === 'ar' ? 'ث' : 's'}` : `${m} ${lang === 'ar' ? 'د' : 'min'}`;
  };
  return (
    <div>
      <ul className="mb-4 flex flex-wrap gap-x-5 gap-y-1.5 text-[13px] text-ink-2">
        <li className="flex items-center gap-2">
          <span aria-hidden className="size-2.5 rounded-full bg-chart-2" />
          {t(weekly ? 'timed.weeklyTime' : 'timed.dailyTime')}
        </li>
      </ul>
      <div className="h-52 sm:h-60" dir="ltr">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 4, left: 4, bottom: 0 }} barCategoryGap="22%">
            <XAxis
              dataKey="date"
              reversed={rtl}
              ticks={ticks}
              interval={0}
              tickLine={false}
              axisLine={false}
              tickMargin={12}
              tickFormatter={(v: string) => shortDay(v, loc)}
              tick={{ fontSize: 12, fill: c['text-muted'] }}
            />
            <YAxis hide domain={[0, (m: number) => Math.max(m, 60)]} />
            <Tooltip
              cursor={{ fill: c['surface-2'] }}
              isAnimationActive={false}
              content={(p) => {
                const pt = (p.payload as TipProps['payload'])?.[0]?.payload;
                if (!p.active || !pt) return null;
                const date = pt.end === pt.date ? formatDay(pt.date, 'long') : `${formatDay(pt.date)} – ${formatDay(pt.end)}`;
                return (
                  <div className="rounded-[14px] bg-ink px-3.5 py-2 text-[13px] text-on-ink shadow-pop">
                    {date}: {pt.total > 0 ? fmt(pt.total) : '—'}
                  </div>
                );
              }}
            />
            <Bar dataKey="total" name={t('timed.dailyTime')} radius={[99, 99, 99, 99]} maxBarSize={14} minPointSize={4} {...motion}>
              {data.map((d) => (
                <Cell key={d.date} fill={d.total > 0 ? c['chart-2'] : c['scale-1']} opacity={d.end === today || d.total > 0 ? 1 : 0.9} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
