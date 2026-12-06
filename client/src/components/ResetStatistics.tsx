import { useMutation, useQueryClient } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../api/client';
import { useI18n } from '../i18n/I18nProvider';
import { useSync } from '../offline/SyncProvider';
import { invalidateLogData } from '../pages/DashboardPage';
import { useToast } from './Toast';
import { Alert, Button, Card, CardTitle, Checkbox, cx, Modal, ModalActions } from './ui';

/** Deletes every rep log of the signed-in user. The account, settings and exercises stay. */
export function ResetStatistics({ hasData }: { hasData: boolean }) {
  const { t, errorMessage } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [understood, setUnderstood] = useState(false);

  const sync = useSync();
  const reset = useMutation({
    // Online only: the server erases the data and moves to a new generation; changes still queued on
    // this device belong to the erased data and are dropped with it (other devices are told on their
    // next sync, and nothing they send from before the reset is applied).
    mutationFn: async () => {
      const r = await api.post<{ deletedLogs: number; generation: number }>('/stats/reset', { confirm: 'RESET_ALL_STATISTICS' });
      await sync.afterReset(r.generation);
      return r;
    },
    onSuccess: async () => {
      setOpen(false);
      toast.success(t('profile.resetDone'));
      // Every count, chart and history list derives from the deleted logs.
      await invalidateLogData(qc);
    },
    onError: (err) => toast.error(err instanceof ApiError && err.code === 'NETWORK_ERROR' ? t('sync.resetOffline') : errorMessage(err)),
  });

  const show = () => {
    setUnderstood(false);
    reset.reset();
    setOpen(true);
  };

  return (
    <section>
      {/* Danger zone (§8): its own card, a --danger outline button; the page is not painted red. */}
      <Card>
        <CardTitle>{t('profile.resetTitle')}</CardTitle>
        <p className="mt-2 max-w-prose text-sm text-ink-2">{t('profile.resetDesc')}</p>
        <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-border pt-5">
          <Button variant="outline" className="border-danger text-danger hover:bg-danger-bg" onClick={show} disabled={!hasData}>
            <RotateCcw className="size-4" aria-hidden />
            {t('profile.resetButton')}
          </Button>
          {!hasData && <p className="text-[13px] text-muted">{t('profile.resetNothing')}</p>}
        </div>
      </Card>

      <Modal open={open} onClose={() => !reset.isPending && setOpen(false)} title={t('profile.resetDialogTitle')}>
        <div className="space-y-3 text-sm">
          <Alert>
            {t('profile.resetWarning')} <strong className="font-semibold">{t('profile.resetIrreversible')}</strong>
          </Alert>
          <p className="text-ink-2">{t('profile.resetKeeps')}</p>
          <label
            className={cx(
              'flex cursor-pointer items-start gap-3 rounded-[14px] border-[1.5px] p-3.5 text-ink transition-colors',
              understood ? 'border-danger/40 bg-danger-bg/50' : 'border-border hover:bg-surface-2',
            )}
          >
            <Checkbox tone="danger" className="mt-0.5" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
            <span>{t('profile.resetConfirmCheck')}</span>
          </label>
        </div>
        <ModalActions>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={reset.isPending}>
            {t('common.cancel')}
          </Button>
          <Button variant="danger" disabled={!understood} loading={reset.isPending} onClick={() => reset.mutate()}>
            <RotateCcw className="size-4" aria-hidden />
            {t('profile.resetConfirm')}
          </Button>
        </ModalActions>
      </Modal>
    </section>
  );
}
