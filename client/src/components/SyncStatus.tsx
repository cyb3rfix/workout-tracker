import { CircleAlert, CircleCheck, CloudOff, CloudUpload, LoaderCircle, RefreshCw, Wifi, WifiOff } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useI18n } from '../i18n/I18nProvider';
import type { MessageKey } from '../i18n/messages';
import { useAuth } from '../lib/auth';
import { formatDuration } from '../lib/duration';
import { useSync } from '../offline/SyncProvider';
import { applyUpdate, onUpdateReady } from '../pwa';
import type { SyncState } from '../offline/sync';
import type { ConflictResult, Operation, RejectedResult } from '../offline/types';
import { Badge, Button, cx, Modal } from './ui';

type Status = 'checking' | 'online' | 'offline' | 'syncing' | 'pending' | 'synced' | 'error';

export function statusOf(s: SyncState): Status {
  if (s.authProblem) return 'error';
  if (s.syncing) return 'syncing';
  if (s.online === null) return 'checking';
  if (s.online === false) return 'offline';
  // Something needs the user's decision (a conflict or a refused change): not "synced".
  if (s.lastError || s.issues > 0) return 'error';
  if (s.pending > 0) return 'pending';
  return s.lastSyncAt ? 'synced' : 'online';
}

/* Brand status language: green = synced/online, blue = syncing, orange = offline/waiting, red = needs you. */
const look: Record<Status, { icon: typeof Wifi; label: MessageKey; tone: string; pill: string }> = {
  checking: { icon: LoaderCircle, label: 'sync.checking', tone: 'text-muted', pill: 'bg-surface-2 text-ink-2' },
  online: { icon: Wifi, label: 'sync.online', tone: 'text-success', pill: 'bg-success-bg text-success' },
  synced: { icon: CircleCheck, label: 'sync.synced', tone: 'text-success', pill: 'bg-success-bg text-success' },
  syncing: { icon: RefreshCw, label: 'sync.syncing', tone: 'text-primary', pill: 'bg-surface-2 text-primary' },
  pending: { icon: CloudUpload, label: 'sync.pending', tone: 'text-danger', pill: 'bg-danger-bg text-danger' },
  offline: { icon: WifiOff, label: 'sync.offline', tone: 'text-danger', pill: 'bg-danger-bg text-danger' },
  error: { icon: CircleAlert, label: 'sync.error', tone: 'text-danger', pill: 'bg-danger-bg text-danger' },
};

const sidebarTone: Record<Status, string> = {
  checking: 'text-on-sidebar-2',
  online: 'text-sidebar-success',
  synced: 'text-sidebar-success',
  syncing: 'text-sidebar-icon',
  pending: 'text-sidebar-danger',
  offline: 'text-sidebar-danger',
  error: 'text-sidebar-danger',
};

/** Header button: connection and sync state at a glance; opens the details. */
/** `mirror`: an extra copy (the phone top bar) without the data-sync-* hooks, so the sidebar one stays the single source. */
export function SyncIndicator({ variant = 'pill', mirror = false }: { variant?: 'pill' | 'sidebar'; mirror?: boolean }) {
  const { state, issues, storageProblem } = useSync();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  if (!state) {
    if (!storageProblem) return null;
    return (
      <span className="flex h-10 items-center px-2 text-muted" title={t('sync.storageUnavailable')}>
        <CloudOff className="size-4" aria-label={t('sync.storageUnavailable')} />
      </span>
    );
  }
  const status = statusOf(state);
  const { icon: Icon, label, pill } = look[status];
  const text = t(label, { n: state.pending });
  if (variant === 'sidebar') {
    // Sidebar footer (docs/reference/design-brief.md §7.1): "● Synced" under the user name, the dot tinted by status.
    return (
      <>
        <button
          onClick={() => setOpen(true)}
          className={cx('relative -ms-1 flex max-w-full items-center gap-1.5 rounded-[8px] px-1 text-[13px] font-medium transition-opacity hover:opacity-80', sidebarTone[status])}
          aria-label={`${t('sync.panelTitle')}: ${text}`}
          title={text}
          {...(!mirror && { 'data-sync-status': status, 'data-pending': state.pending, 'data-issues': state.issues })}
        >
          <span className={cx('size-2 shrink-0 rounded-full bg-current', (status === 'syncing' || status === 'checking') && 'animate-pulse')} aria-hidden />
          <span className={cx('truncate', mirror && 'max-[419px]:sr-only')}>{text}</span>
          {issues.length > 0 && <span className="size-2 shrink-0 rounded-full bg-sidebar-danger" aria-hidden />}
        </button>
        <SyncPanel open={open} onClose={() => setOpen(false)} />
      </>
    );
  }
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className={cx('relative flex h-10 items-center rounded-[14px] px-1 transition-opacity hover:opacity-85')}
        aria-label={`${t('sync.panelTitle')}: ${text}`}
        title={text}
        data-sync-status={status}
        data-pending={state.pending}
        data-issues={state.issues}
      >
        <span className={cx('flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold', pill)}>
          <Icon className={cx('size-4', (status === 'syncing' || status === 'checking') && 'animate-spin')} aria-hidden />
          <span className="hidden sm:inline">{status === 'pending' || (status === 'offline' && state.pending) ? state.pending : t(label)}</span>
          {status === 'offline' && state.pending > 0 && <span className="num sm:hidden">{state.pending}</span>}
        </span>
        {issues.length > 0 && <span className="absolute end-0.5 top-1 size-2.5 rounded-full bg-danger ring-2 ring-surface" aria-hidden />}
      </button>
      <SyncPanel open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

function SyncPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { state, issues, retry } = useSync();
  const { t, formatDateTime } = useI18n();
  useNow(30_000);
  if (!state) return null;
  const status = statusOf(state);
  const { icon: Icon, label, pill } = look[status];
  return (
    <Modal open={open} onClose={onClose} title={t('sync.panelTitle')}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3 rounded-[20px] border border-border bg-surface-2 p-3">
          <span className={cx('flex size-10 shrink-0 items-center justify-center rounded-[14px]', pill)}>
            <Icon className={cx('size-5', status === 'syncing' && 'animate-spin')} aria-hidden />
          </span>
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-medium text-ink">{t(label, { n: state.pending })}</p>
            <p className="text-muted">{state.lastSyncAt ? t('sync.lastSync', { time: formatDateTime(state.lastSyncAt) }) : t('sync.never')}</p>
            {state.pending > 0 && status !== 'pending' && <p className="text-muted">{t('sync.pending', { n: state.pending })}</p>}
            {state.lastError && state.lastError !== 'OFFLINE' && !state.authProblem && <p className="text-danger">{state.lastError}</p>}
          </div>
          <Button size="sm" variant="secondary" onClick={retry} loading={state.syncing} disabled={!!state.authProblem}>
            <RefreshCw className="size-4" aria-hidden />
            {t('sync.retry')}
          </Button>
        </div>
        {issues.length > 0 && (
          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-ink">{t('sync.issues', { n: issues.length })}</h3>
            {issues.map((op) => (
              <IssueCard key={op.operationId} op={op} />
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

const opLabel: Record<Operation['operationType'], MessageKey> = {
  'log.create': 'sync.opCreate',
  'log.update': 'sync.opUpdate',
  'log.delete': 'sync.opDelete',
  'session.create': 'sync.opSessionCreate',
  'session.delete': 'sync.opSessionDelete',
};

function IssueCard({ op }: { op: Operation }) {
  const { keepMine, keepServer, dismiss, exerciseName, localEntry, localSession } = useSync();
  const { t, formatDay, lang } = useI18n();
  const [busy, setBusy] = useState(false);
  const run = (fn: (id: string) => Promise<void>) => async () => {
    setBusy(true);
    try {
      await fn(op.operationId);
    } finally {
      setBusy(false);
    }
  };
  const isSession = op.entityType === 'session';
  const mine = isSession ? localSession(op.entityId) : localEntry(op.entityId);
  const describe = (e: { exerciseId: string; date: string; reps?: number; durationSeconds?: number } | null): ReactNode =>
    e
      ? `${exerciseName(e.exerciseId)} · ${formatDay(e.date)} · ${
          e.durationSeconds !== undefined ? formatDuration(e.durationSeconds, lang) : t('sync.repsValue', { n: e.reps ?? 0 })
        }`
      : t('sync.deletedValue');
  const subject =
    mine ??
    (op.operationType === 'log.create' || op.operationType === 'session.create'
      ? op.payload
      : op.operationType === 'log.update' || op.operationType === 'session.delete'
        ? (op.local ?? null)
        : null);

  if (op.status === 'rejected') {
    const r = op.result as RejectedResult | undefined;
    const reasonKey = `error.${r?.code}` as MessageKey;
    const reason = r ? (t(reasonKey) !== reasonKey ? t(reasonKey) : r.message) : '';
    return (
      <div className="space-y-2 rounded-[20px] border border-danger/30 bg-surface p-3.5 text-sm" data-testid="sync-issue">
        <div className="flex items-center gap-2">
          <Badge tone="danger">{t(opLabel[op.operationType])}</Badge>
          {subject && <span className="truncate text-ink-2">{describe(subject)}</span>}
        </div>
        <p className="text-ink">{t('sync.rejected', { reason })}</p>
        <div className="flex justify-end">
          <Button size="sm" variant="secondary" loading={busy} onClick={run(dismiss)}>
            {t('sync.dismiss')}
          </Button>
        </div>
      </div>
    );
  }

  const c = op.result as ConflictResult | undefined;
  return (
    <div className="space-y-2 rounded-[20px] border border-danger/40 bg-surface p-3.5 text-sm" data-testid="sync-issue">
      <div className="flex items-center gap-2">
        <Badge tone="warning">{t(opLabel[op.operationType])}</Badge>
      </div>
      {c && <p className="text-ink">{t(`sync.conflict.${c.code}` as MessageKey)}</p>}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-muted">{t('sync.server')}</dt>
        <dd className="text-ink-2">{isSession ? t('sync.sessionServerReset') : describe(c?.log ?? null)}</dd>
        <dt className="text-muted">{t('sync.mine')}</dt>
        <dd className="text-ink-2">{describe(mine)}</dd>
      </dl>
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="secondary" loading={busy} onClick={run(keepServer)}>
          {t('sync.keepServer')}
        </Button>
        <Button size="sm" loading={busy} onClick={run(keepMine)}>
          {t('sync.keepMine')}
        </Button>
      </div>
    </div>
  );
}

/** Notices shown above every page: offline session, incomplete local copy, storage trouble. */
export function SyncNotices() {
  const { offline } = useAuth();
  const { state, storageProblem } = useSync();
  const { t, formatDateTime } = useI18n();
  const notes: string[] = [];
  if (storageProblem) notes.push(t('sync.storageUnavailable'));
  if (state && (offline || state.online === false)) {
    // Never let the device's copy pass for live data: say how old it is.
    const asOf = state.lastSyncAt ? t('sync.offlineAsOf', { time: formatDateTime(state.lastSyncAt) }) : t('sync.offlineNever');
    notes.push(`${t('sync.offlineSession')} ${asOf}`);
  }
  if (state && !state.bootstrapped) notes.push(t('sync.incomplete'));
  if (!notes.length) return null;
  return (
    <div className="mb-4 space-y-2" role="status">
      {notes.map((n) => (
        <p key={n} className="flex items-start gap-2.5 rounded-[14px] border border-danger/25 bg-danger-bg px-3.5 py-2.5 text-sm font-medium text-danger">
          <CloudOff className="mt-0.5 size-4 shrink-0" aria-hidden />
          {n}
        </p>
      ))}
    </div>
  );
}

/** Marks an entry that only exists on this device so far, or needs a decision. */
export function SyncBadge({ pending, conflict }: { pending?: boolean; conflict?: boolean }) {
  const { t } = useI18n();
  if (conflict) return <Badge tone="warning">{t('sync.conflictBadge')}</Badge>;
  if (pending)
    return (
      <span className="inline-flex items-center gap-1 text-xs text-muted" title={t('sync.pendingBadge')}>
        <CloudUpload className="size-3.5" aria-hidden />
        <span className="sr-only sm:not-sr-only">{t('sync.pendingBadge')}</span>
      </span>
    );
  return null;
}

/** A new app version is installed and waiting: offer to switch to it (never forced mid-entry). */
export function UpdatePrompt() {
  const { t } = useI18n();
  const [ready, setReady] = useState(false);
  useEffect(() => onUpdateReady((sw) => setReady(!!sw)), []);
  if (!ready) return null;
  return (
    <div role="status" className="animate-rise fixed inset-x-0 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-[55] flex justify-center px-4 md:bottom-6">
      <div className="flex w-full max-w-sm items-center gap-3 rounded-[20px] border border-border bg-surface px-4 py-3 text-sm shadow-pop">
        <RefreshCw className="size-5 shrink-0 text-primary" aria-hidden />
        <p className="min-w-0 flex-1 text-ink">{t('update.available')}</p>
        <Button size="sm" onClick={applyUpdate}>
          {t('update.reload')}
        </Button>
      </div>
    </div>
  );
}
