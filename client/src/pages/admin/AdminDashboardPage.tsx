import { useQuery } from '@tanstack/react-query';
import { Dumbbell, Hash, UserCheck, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import type { AdminOverview } from '../../api/types';
import { Card, CardTitle, EmptyState, ErrorState, PageHeader, Skeleton, StatGrid, StatTile, cx, pressable } from '../../components/ui';
import { useI18n } from '../../i18n/I18nProvider';

export function AdminDashboardPage() {
  const { t, formatDay, formatNumber, formatDateTime } = useI18n();
  const q = useQuery({ queryKey: ['admin', 'overview'], queryFn: () => api.get<AdminOverview>('/admin/overview') });

  return (
    <>
      <PageHeader
        eyebrow={q.data && formatDay(q.data.date, 'long')}
        title={t('admin.overview')}
        actions={
          <Link
            to="/admin/exercises"
            className={cx('inline-flex h-[46px] items-center gap-2 rounded-full bg-primary px-5 text-[15px] font-semibold text-on-primary hover:bg-primary-hover', pressable)}
          >
            <Dumbbell className="size-4" aria-hidden />
            {t('admin.manageExercises')}
          </Link>
        }
      />
      {q.isPending ? (
        <Skeleton className="mt-9 h-56 lg:h-36" />
      ) : q.error ? (
        <Card>
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </Card>
      ) : (
        <>
          <StatGrid className="wt-fade-in mt-9 grid-cols-2 lg:grid-cols-4">
            <StatTile label={t('admin.usersCount')} value={formatNumber(q.data.users)} icon={<Users aria-hidden />} tone="neutral" />
            <StatTile
              label={t('admin.activeExercises')}
              value={formatNumber(q.data.exercises.active)}
              hint={`${t('admin.statusInactive')}: ${formatNumber(q.data.exercises.inactive)} · ${t('admin.statusArchived')}: ${formatNumber(q.data.exercises.archived)}`}
              icon={<Dumbbell aria-hidden />}
              tone="success"
            />
            <StatTile label={t('admin.repsToday')} value={formatNumber(q.data.today.reps)} icon={<Hash aria-hidden />} />
            <StatTile label={t('admin.activeUsersToday')} value={formatNumber(q.data.today.activeUsers)} icon={<UserCheck aria-hidden />} tone="neutral" />
          </StatGrid>

          <Card flush className="mt-9 overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-5 sm:px-7">
              <CardTitle>{t('admin.recentUsers')}</CardTitle>
              <Link to="/admin/users" className="text-sm font-semibold text-primary hover:underline">
                {t('nav.users')}
              </Link>
            </div>
            {q.data.recentUsers.length === 0 ? (
              <EmptyState title={t('admin.noUsers')} />
            ) : (
              <ul className="divide-y divide-border">
                {q.data.recentUsers.map((u) => (
                  <li key={u.id} className="flex items-center gap-3 px-5 py-3.5 text-[15px] transition-colors hover:bg-surface-2/40 sm:px-7">
                    <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-scale-2 text-sm font-bold text-primary uppercase">
                      {u.username.slice(0, 1)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium text-ink" dir="auto" title={u.username}>{u.username}</div>
                      <div className="truncate text-[13px] text-muted" dir="ltr">{u.email}</div>
                    </div>
                    <span className="text-[13px] text-muted tabular-nums">{formatDateTime(u.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </>
  );
}
