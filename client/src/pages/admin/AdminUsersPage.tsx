import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Search, ShieldCheck, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { api, fieldErrors } from '../../api/client';
import type { AdminUser, Paginated } from '../../api/types';
import { useToast } from '../../components/Toast';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Pagination, Skeleton, cx, tableHead, tableRow, td as cellTd, th } from '../../components/ui';
import { useI18n } from '../../i18n/I18nProvider';
import { checkPassword, isolate, PASSWORD_MAX } from '../../lib/validate';

export function AdminUsersPage() {
  const { t, formatDay, formatNumber } = useI18n();
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [page, setPage] = useState(1);
  const [deleting, setDeleting] = useState<AdminUser | null>(null);
  const [resetting, setResetting] = useState<AdminUser | null>(null);

  useEffect(() => {
    const id = setTimeout(() => {
      setDebounced(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(id);
  }, [search]);

  const q = useQuery({
    queryKey: ['admin', 'users', debounced, page],
    queryFn: () =>
      api.get<Paginated<AdminUser>>(`/admin/users?${new URLSearchParams({ page: String(page), pageSize: '20', ...(debounced && { search: debounced }) })}`),
    placeholderData: keepPreviousData,
  });

  const thEnd = cx(th, 'text-end');
  const td = cx(cellTd, 'whitespace-nowrap');

  return (
    <>
      <PageHeader eyebrow={q.data && `${formatNumber(q.data.total)} · ${t('admin.usersCount')}`} title={t('admin.usersTitle')} />
      <div className="relative mt-9 mb-5 max-w-sm">
        <Search className="pointer-events-none absolute start-4 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
        <Input
          type="search"
          aria-label={t('admin.searchUsers')}
          placeholder={t('admin.searchUsers')}
          className="ps-11"
          maxLength={100}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      {q.isPending ? (
        <Skeleton className="h-80 rounded-[28px]" />
      ) : q.error ? (
        <Card>
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </Card>
      ) : q.data.items.length === 0 ? (
        <Card>
          <EmptyState title={t('admin.noUsers')} />
        </Card>
      ) : (
        <Card flush className="overflow-hidden">
          <div className={cx('relative overflow-x-auto', q.isFetching && 'opacity-70')}>
            <table className="w-full">
              <thead className={tableHead}>
                <tr>
                  <th className={th}>{t('auth.username')}</th>
                  <th className={th}>{t('auth.email')}</th>
                  <th className={th}>{t('admin.joined')}</th>
                  <th className={th}>{t('admin.lastActive')}</th>
                  <th className={thEnd}>{t('admin.activeDays')}</th>
                  <th className={thEnd}>{t('admin.totalReps')}</th>
                  <th className={thEnd}>{t('admin.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {q.data.items.map((u) => (
                  <tr key={u.id} className={tableRow}>
                    <td className={cx(td, 'font-medium text-ink')}>
                      <span className="inline-flex max-w-48 items-center gap-2.5">
                        <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-scale-2 text-xs font-bold text-primary uppercase">
                          {u.username.slice(0, 1)}
                        </span>
                        <span className="min-w-0 truncate" dir="auto" title={u.username}>{u.username}</span>
                        {u.role === 'ADMIN' && (
                          <Badge tone="accent" icon={false}>
                            {t('admin.roleAdmin')}
                          </Badge>
                        )}
                      </span>
                    </td>
                    <td className={cx(td, 'text-ink-2')} dir="ltr">{u.email}</td>
                    <td className={cx(td, 'text-ink-2')}>{formatDay(u.createdAt.slice(0, 10))}</td>
                    <td className={cx(td, 'text-ink-2')}>{u.lastActive ? formatDay(u.lastActive) : t('common.never')}</td>
                    <td className={cx(td, 'num text-end font-display text-[17px] text-ink-2')}>{formatNumber(u.activeDays)}</td>
                    <td className={cx(td, 'num text-end font-display text-[17px] text-ink')}>{formatNumber(u.totalReps)}</td>
                    <td className={cx(td, 'py-2 text-end')}>
                      {u.role === 'USER' ? (
                        <div className="inline-flex gap-1">
                          <Button size="sm" variant="ghost" onClick={() => setResetting(u)} aria-label={`${t('admin.resetPassword')}: ${u.username}`}>
                            <KeyRound className="size-4" aria-hidden />
                            <span className="hidden 2xl:inline">{t('admin.resetPassword')}</span>
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-danger hover:bg-danger-bg hover:text-danger"
                            onClick={() => setDeleting(u)}
                            aria-label={`${t('admin.deleteAccount')}: ${u.username}`}
                          >
                            <Trash2 className="size-4" aria-hidden />
                            <span className="hidden 2xl:inline">{t('admin.deleteAccount')}</span>
                          </Button>
                        </div>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs text-muted">
                          <ShieldCheck className="size-4" aria-hidden />
                          {t('admin.protected')}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={q.data.page} totalPages={q.data.totalPages} onChange={setPage} />
        </Card>
      )}
      <DeleteUserDialog
        user={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={() => {
          // Deleting the only row of a later page would otherwise leave an empty page.
          if (q.data && q.data.items.length === 1 && page > 1) setPage(page - 1);
        }}
      />
      <ResetPasswordDialog user={resetting} onClose={() => setResetting(null)} />
    </>
  );
}

function UserIdentity({ user }: { user: AdminUser }) {
  const { t } = useI18n();
  return (
    <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-[20px] bg-surface-2 px-4 py-3.5 text-sm">
      <dt className="text-muted">{t('auth.username')}</dt>
      <dd className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]" dir="auto">
        {user.username}
      </dd>
      <dt className="text-muted">{t('auth.email')}</dt>
      <dd className="min-w-0 break-all text-ink" dir="ltr">
        {user.email}
      </dd>
    </dl>
  );
}

function DeleteUserDialog({ user, onClose, onDeleted }: { user: AdminUser | null; onClose: () => void; onDeleted: () => void }) {
  const { t, errorMessage } = useI18n();
  const toast = useToast();
  const qc = useQueryClient();
  const del = useMutation({
    mutationFn: (u: AdminUser) => api.delete<{ deleted: { username: string } }>(`/admin/users/${u.id}`),
    onSuccess: async (r) => {
      toast.success(t('admin.userDeleted', { name: isolate(r.deleted.username) }));
      onDeleted();
      onClose();
      // Refreshes the user list and the overview statistics.
      await qc.invalidateQueries({ queryKey: ['admin'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Modal open={!!user} onClose={() => !del.isPending && onClose()} title={t('admin.deleteUserTitle')}>
      {user && (
        <>
          <p className="text-sm text-ink-2">{t('admin.deleteUserBody')}</p>
          <UserIdentity user={user} />
          <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={onClose} disabled={del.isPending}>
              {t('common.cancel')}
            </Button>
            <Button variant="danger" loading={del.isPending} onClick={() => del.mutate(user)}>
              <Trash2 className="size-4" aria-hidden />
              {t('admin.deleteUserConfirm')}
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}

function ResetPasswordDialog({ user, onClose }: { user: AdminUser | null; onClose: () => void }) {
  const { t, errorMessage } = useI18n();
  const toast = useToast();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    setPassword('');
    setError(null);
    setFormError(null);
  }, [user]);

  const reset = useMutation({
    mutationFn: (u: AdminUser) => api.post<void>(`/admin/users/${u.id}/reset-password`, { newPassword: password, confirmPassword: password }),
    onSuccess: (_r, u) => {
      toast.success(t('admin.passwordReset', { name: isolate(u.username) }));
      onClose();
    },
    onError: (err) => {
      const fe = fieldErrors(err);
      if (fe.newPassword) setError(fe.newPassword);
      else setFormError(errorMessage(err));
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const p = checkPassword(password);
    setError(p && t(p));
    if (!p && user) reset.mutate(user);
  };

  return (
    <Modal open={!!user} onClose={() => !reset.isPending && onClose()} title={t('admin.resetPasswordTitle')}>
      {user && (
        <form onSubmit={onSubmit} noValidate>
          <p className="text-sm text-ink-2">{t('admin.resetPasswordBody')}</p>
          <UserIdentity user={user} />
          <div className="mt-4 space-y-4">
            {formError && <Alert>{formError}</Alert>}
            <Field label={t('admin.temporaryPassword')} error={error ?? undefined} hint={t('auth.passwordHint')}>
              {(id, d) => (
                <Input
                  id={id}
                  aria-describedby={d}
                  invalid={!!error}
                  type="text"
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={PASSWORD_MAX}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              )}
            </Field>
          </div>
          <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="secondary" onClick={onClose} disabled={reset.isPending}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" loading={reset.isPending}>
              <KeyRound className="size-4" aria-hidden />
              {t('admin.resetPassword')}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
