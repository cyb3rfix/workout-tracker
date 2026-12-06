import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, History, Pencil, Plus, Power, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api, ApiError, fieldErrors } from '../../api/client';
import type { AdminExercise, ExerciseStatus, GoalType } from '../../api/types';
import { ExerciseIcon } from '../../components/ExerciseIcon';
import { ExerciseIconPicker } from '../../components/ExerciseIconPicker';
import { useToast } from '../../components/Toast';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  IconButton,
  Input,
  Modal,
  PageHeader,
  SegmentedControl,
  Select,
  Skeleton,
  Textarea,
} from '../../components/ui';
import { useI18n } from '../../i18n/I18nProvider';
import type { MessageKey } from '../../i18n/messages';
import { formatClock, formatDuration, joinSeconds, MAX_DURATION_SECONDS, splitSeconds } from '../../lib/duration';

type Filter = 'ALL' | ExerciseStatus;
const FILTERS: Filter[] = ['ALL', 'ACTIVE', 'INACTIVE', 'ARCHIVED'];
const statusKey: Record<ExerciseStatus, MessageKey> = {
  ACTIVE: 'admin.statusActive',
  INACTIVE: 'admin.statusInactive',
  ARCHIVED: 'admin.statusArchived',
};

function ExerciseStatusBadge({ status }: { status: ExerciseStatus }) {
  const { t } = useI18n();
  const tone = status === 'ACTIVE' ? 'success' : status === 'INACTIVE' ? 'warning' : 'neutral';
  return <Badge tone={tone}>{t(statusKey[status])}</Badge>;
}

function useInvalidateExercises() {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: ['admin'] })]);
}

export function AdminExercisesPage() {
  const { t } = useI18n();
  const [filter, setFilter] = useState<Filter>('ALL');
  const [editing, setEditing] = useState<AdminExercise | 'new' | null>(null);
  const [deleting, setDeleting] = useState<AdminExercise | null>(null);
  const q = useQuery({
    queryKey: ['admin', 'exercises', filter],
    queryFn: () => api.get<{ items: AdminExercise[] }>(`/admin/exercises?status=${filter}`).then((r) => r.items),
  });

  return (
    <>
      <PageHeader
        title={t('admin.exercisesTitle')}
        subtitle={t('admin.exercisesDesc')}
        actions={
          <Button onClick={() => setEditing('new')}>
            <Plus className="size-4" aria-hidden />
            {t('admin.addExercise')}
          </Button>
        }
      />

      <SegmentedControl
        className="mt-8 mb-6"
        label={t('admin.exercisesTitle')}
        value={filter}
        onChange={setFilter}
        options={FILTERS.map((f) => ({ value: f, label: f === 'ALL' ? t('admin.filterAll') : t(statusKey[f]) }))}
      />

      {q.isPending ? (
        <Skeleton className="h-96 rounded-[28px]" />
      ) : q.error ? (
        <Card>
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </Card>
      ) : q.data.length === 0 ? (
        <Card>
          <EmptyState
            title={t('admin.noExercisesTitle')}
            body={t('admin.noExercisesBody')}
            action={
              filter === 'ALL' && (
                <Button onClick={() => setEditing('new')}>
                  <Plus className="size-4" aria-hidden />
                  {t('admin.addExercise')}
                </Button>
              )
            }
          />
        </Card>
      ) : (
        <Card flush>
          <ol className="divide-y divide-border">
            {q.data.map((ex, i) => (
              <li key={ex.id}>
                <ExerciseRow index={i} exercise={ex} onEdit={() => setEditing(ex)} onDelete={() => setDeleting(ex)} />
              </li>
            ))}
          </ol>
        </Card>
      )}

      <Modal
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? t('admin.addExercise') : t('admin.editExercise')}
        wide
      >
        {editing !== null && (
          <ExerciseForm key={editing === 'new' ? 'new' : editing.id} exercise={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />
        )}
      </Modal>
      <DeleteDialog exercise={deleting} onClose={() => setDeleting(null)} />
    </>
  );
}

/** One row of the exercise card (§8, like Today's set): index, name and tip, details, target, actions. */
function ExerciseRow({ index, exercise: ex, onEdit, onDelete }: { index: number; exercise: AdminExercise; onEdit: () => void; onDelete: () => void }) {
  const { t, lang, formatDay, formatNumber, formatDateTime, errorMessage } = useI18n();
  const toast = useToast();
  const invalidate = useInvalidateExercises();
  const timed = ex.goalType === 'DURATION' && !!ex.targetSeconds;
  const setStatus = useMutation({
    mutationFn: (status: ExerciseStatus) => api.patch(`/admin/exercises/${ex.id}`, { status }),
    onSuccess: async () => {
      toast.success(t('admin.updated'));
      await invalidate();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <div className="flex flex-wrap items-start gap-x-4 gap-y-4 px-5 py-6 transition-colors duration-(--dur-hover) hover:bg-surface-2/40 sm:px-7 lg:flex-nowrap">
      <span aria-hidden className="hidden w-8 shrink-0 pt-0.5 font-display sm:block text-2xl font-light text-muted italic">
        {formatNumber(index + 1).padStart(2, '0')}
      </span>
      <div className="min-w-0 flex-1 basis-60">
        <div className="flex flex-wrap items-center gap-2.5">
          <ExerciseIcon icon={ex.icon} size="sm" />
          <h3 className="text-[17px] font-semibold text-ink">{ex.name}</h3>
          <ExerciseStatusBadge status={ex.status} />
        </div>
        {ex.description && (
          <p dir="auto" className="mt-1.5 line-clamp-2 text-[15px] text-ink-2">
            {ex.description}
          </p>
        )}
        <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-muted">
          <div>
            <dt className="inline">{t('admin.availableFrom')}: </dt>
            <dd className="inline text-ink-2">{formatDay(ex.availableFrom)}</dd>
          </div>
          <div>
            <dt className="inline">{t('admin.publishedAt')}: </dt>
            <dd className="inline text-ink-2 tabular-nums">{formatDateTime(ex.publishedAt)}</dd>
          </div>
          <div>
            <dt className="inline">{t('admin.updatedAt')}: </dt>
            <dd className="inline text-ink-2 tabular-nums">{formatDateTime(ex.updatedAt)}</dd>
          </div>
          <div>
            <dt className="inline">{t('admin.usage')}: </dt>
            <dd className="num inline text-ink-2">{t('admin.usageValue', { reps: formatNumber(ex.totalReps), logs: formatNumber(ex.logCount) })}</dd>
          </div>
          {!!ex.sessionCount && (
            <div>
              <dt className="inline">{t('admin.usageTimed')}: </dt>
              <dd className="num inline text-ink-2">
                {t('admin.usageTimedValue', { time: formatDuration(ex.totalSeconds ?? 0, lang), n: formatNumber(ex.sessionCount) })}
              </dd>
            </div>
          )}
        </dl>
      </div>
      <div className="flex w-full flex-wrap items-center gap-x-2 gap-y-3 sm:flex-nowrap sm:gap-x-3 sm:ps-13 lg:w-auto lg:shrink-0 lg:ps-0">
        <div className="flex w-full items-baseline gap-2 sm:me-auto sm:block sm:w-auto sm:text-start lg:me-2 lg:text-end">
          <span className="big-num num block text-[2rem] text-ink" dir="ltr">
            {timed ? formatClock(ex.targetSeconds!) : formatNumber(ex.dailyTarget)}
          </span>
          <span className="block text-xs text-muted">{t(timed ? 'admin.durationGoal' : 'admin.dailyTarget')}</span>
        </div>
        {ex.status === 'ACTIVE' ? (
          <Button size="sm" variant="outline" loading={setStatus.isPending} onClick={() => setStatus.mutate('INACTIVE')}>
            <Power className="size-3.5" aria-hidden />
            {t('admin.deactivate')}
          </Button>
        ) : (
          <Button size="sm" variant="outline" loading={setStatus.isPending} onClick={() => setStatus.mutate('ACTIVE')}>
            <Power className="size-3.5" aria-hidden />
            {t('admin.activate')}
          </Button>
        )}
        {ex.status !== 'ARCHIVED' && (
          <IconButton label={t('admin.archive')} variant="secondary" disabled={setStatus.isPending} onClick={() => setStatus.mutate('ARCHIVED')}>
            <Archive className="size-[18px]" aria-hidden />
          </IconButton>
        )}
        <IconButton label={t('common.edit')} variant="secondary" onClick={onEdit}>
          <Pencil className="size-[18px]" aria-hidden />
        </IconButton>
        <IconButton label={t('common.delete')} variant="secondary" className="text-danger hover:bg-danger-bg" onClick={onDelete}>
          <Trash2 className="size-[18px]" aria-hidden />
        </IconButton>
      </div>
    </div>
  );
}

type Form = {
  name: string;
  description: string;
  icon: string;
  goalType: GoalType;
  dailyTarget: string;
  hours: string;
  minutes: string;
  seconds: string;
  status: ExerciseStatus;
  availableFrom: string;
};
type Errors = Partial<Record<keyof Form | 'targetSeconds', string>>;

function ExerciseForm({ exercise, onDone }: { exercise: AdminExercise | null; onDone: () => void }) {
  const { t, lang, errorMessage, formatDateTime, formatNumber } = useI18n();
  const toast = useToast();
  const invalidate = useInvalidateExercises();
  const goal = splitSeconds(exercise?.targetSeconds ?? 0);
  const hasSeconds = !!exercise?.targetSeconds;
  const [form, setForm] = useState<Form>({
    name: exercise?.name ?? '',
    description: exercise?.description ?? '',
    icon: exercise?.icon ?? 'dumbbell',
    goalType: exercise?.goalType ?? 'REPS',
    // A timed exercise holds a placeholder rep goal (1) until it is switched to repetitions: never shown.
    dailyTarget: exercise && exercise.goalType === 'REPS' ? String(exercise.dailyTarget) : '',
    hours: hasSeconds ? String(goal.h) : '',
    minutes: hasSeconds ? String(goal.m) : '',
    seconds: hasSeconds ? String(goal.s) : '',
    status: exercise?.status ?? 'ACTIVE',
    availableFrom: exercise?.availableFrom ?? '',
  });
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);

  const detail = useQuery({
    queryKey: ['admin', 'exercise', exercise?.id],
    queryFn: () => api.get<{ exercise: AdminExercise }>(`/admin/exercises/${exercise!.id}`).then((r) => r.exercise),
    enabled: !!exercise,
  });

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      exercise ? api.patch(`/admin/exercises/${exercise.id}`, body) : api.post('/admin/exercises', body),
    onSuccess: async () => {
      toast.success(t(exercise ? 'admin.updated' : 'admin.created'));
      await invalidate();
      onDone();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'EXERCISE_EXISTS') return setErrors({ name: t('error.EXERCISE_EXISTS') });
      const fe = fieldErrors(err);
      if (Object.keys(fe).length) setErrors(fe as Errors);
      else setFormError(errorMessage(err));
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const v: Errors = {};
    const name = form.name.trim();
    if (name.length < 2 || name.length > 60) v.name = t('validation.name');
    if (form.description.trim().length > 500) v.description = t('validation.note');
    const target = form.dailyTarget.trim();
    const seconds = joinSeconds(form.hours, form.minutes, form.seconds);
    if (form.goalType === 'REPS') {
      if (!/^\d+$/.test(target) || Number(target) < 1 || Number(target) > 10_000) v.dailyTarget = t('validation.target');
    } else if (seconds === null || seconds < 1 || seconds > MAX_DURATION_SECONDS) {
      v.targetSeconds = t('validation.duration');
    }
    setErrors(v);
    if (Object.keys(v).length) return;

    const body: Record<string, unknown> = {
      name,
      description: form.description.trim() || null,
      icon: form.icon,
      goalType: form.goalType,
      ...(form.goalType === 'REPS' ? { dailyTarget: Number(target) } : { targetSeconds: seconds }),
      status: form.status,
      ...(form.availableFrom && { availableFrom: form.availableFrom }),
    };
    if (exercise) {
      // Send only what changed so an untouched target never creates a history row.
      for (const k of Object.keys(body)) {
        if (body[k] === (exercise as unknown as Record<string, unknown>)[k]) delete body[k];
      }
      if (Object.keys(body).length === 0) return onDone();
    }
    save.mutate(body);
  };

  const targetChanged =
    !!exercise &&
    (form.goalType !== exercise.goalType ||
      (form.goalType === 'REPS'
        ? form.dailyTarget.trim() !== String(exercise.dailyTarget)
        : joinSeconds(form.hours, form.minutes, form.seconds) !== exercise.targetSeconds));
  const timeInput = (field: 'hours' | 'minutes' | 'seconds', label: string, max: number, id?: string, d?: string) => (
    <label className="flex min-w-0 flex-1 items-center gap-1.5">
      <Input
        id={id}
        aria-describedby={d}
        aria-label={label}
        invalid={!!errors.targetSeconds}
        type="number"
        inputMode="numeric"
        min={0}
        max={max}
        step={1}
        dir="ltr"
        className="num min-w-0"
        data-testid={`goal-${field}`}
        value={form[field]}
        onChange={(e) => setForm({ ...form, [field]: e.target.value })}
        onKeyDown={(e) => {
          if (['e', 'E', '+', '-', '.', ','].includes(e.key)) e.preventDefault();
        }}
      />
      <span aria-hidden className="shrink-0 text-xs text-muted">
        {label}
      </span>
    </label>
  );

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {formError && <Alert>{formError}</Alert>}
      <Field label={t('admin.name')} error={errors.name}>
        {(id, d) => (
          <Input id={id} aria-describedby={d} invalid={!!errors.name} maxLength={60} autoFocus
            value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        )}
      </Field>
      <Field label={t('admin.description')} optional error={errors.description}>
        {(id, d) => (
          <Textarea id={id} aria-describedby={d} invalid={!!errors.description} maxLength={500} rows={2}
            value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        )}
      </Field>
      <div>
        <p className="mb-2 text-sm font-medium text-ink">{t('admin.goalType')}</p>
        <SegmentedControl
          label={t('admin.goalType')}
          value={form.goalType}
          onChange={(goalType) => {
            setErrors({ ...errors, dailyTarget: undefined, targetSeconds: undefined });
            setForm({ ...form, goalType });
          }}
          options={[
            { value: 'REPS' as GoalType, label: t('admin.goalReps') },
            { value: 'DURATION' as GoalType, label: t('admin.goalDuration') },
          ]}
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {form.goalType === 'REPS' ? (
          <Field label={t('admin.dailyTarget')} error={errors.dailyTarget} hint={targetChanged ? t('admin.targetNote') : undefined}>
            {(id, d) => (
              <Input id={id} aria-describedby={d} invalid={!!errors.dailyTarget} type="number" inputMode="numeric" min={1} max={10000} dir="ltr" className="num"
                value={form.dailyTarget} onChange={(e) => setForm({ ...form, dailyTarget: e.target.value })} />
            )}
          </Field>
        ) : (
          <Field label={t('admin.durationGoal')} error={errors.targetSeconds} hint={targetChanged ? t('admin.targetNote') : t('admin.durationHint')}>
            {(id, d) => (
              <div className="flex gap-2" data-testid="duration-goal">
                {timeInput('hours', t('admin.hours'), 24, id, d)}
                {timeInput('minutes', t('admin.minutes'), 59, undefined, d)}
                {timeInput('seconds', t('admin.seconds'), 59, undefined, d)}
              </div>
            )}
          </Field>
        )}
        <Field label={t('admin.status')}>
          {(id) => (
            <Select id={id} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as ExerciseStatus })}>
              <option value="ACTIVE">{t('admin.statusActive')}</option>
              <option value="INACTIVE">{t('admin.statusInactive')}</option>
              {exercise?.status === 'ARCHIVED' && <option value="ARCHIVED">{t('admin.statusArchived')}</option>}
            </Select>
          )}
        </Field>
        <Field label={t('admin.availableFrom')} optional={!exercise} error={errors.availableFrom}>
          {(id, d) => (
            <Input id={id} aria-describedby={d} type="date" dir="ltr" value={form.availableFrom}
              onChange={(e) => setForm({ ...form, availableFrom: e.target.value })} />
          )}
        </Field>
      </div>
      <ExerciseIconPicker value={form.icon} onChange={(icon) => setForm({ ...form, icon })} />

      {exercise && (
        <section className="rounded-[20px] bg-surface-2 p-4">
          <h3 className="mb-2 flex items-center gap-1.5 text-sm font-medium text-ink">
            <History className="size-4" aria-hidden />
            {t('admin.targetHistory')}
          </h3>
          {detail.isPending ? (
            <Skeleton className="h-10" />
          ) : detail.data?.targetHistory?.length ? (
            <ol className="space-y-1 text-xs">
              {detail.data.targetHistory.map((h, i) => (
                <li key={i} className="flex justify-between gap-4">
                  <span className="tabular-nums text-muted">{formatDateTime(h.changedAt)}</span>
                  <span className="num font-medium text-ink">
                    {h.goalType === 'DURATION' && h.targetSeconds
                      ? `${t('admin.goalDuration')} · ${formatDuration(h.targetSeconds, lang)}`
                      : `${formatNumber(h.dailyTarget)} ${t('common.reps')}`}
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-xs text-muted">—</p>
          )}
        </section>
      )}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="secondary" onClick={onDone}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={save.isPending}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}

function DeleteDialog({ exercise, onClose }: { exercise: AdminExercise | null; onClose: () => void }) {
  const { t, errorMessage } = useI18n();
  const toast = useToast();
  const invalidate = useInvalidateExercises();
  const del = useMutation({
    mutationFn: (id: string) => api.delete<{ result: 'archived' | 'deleted' }>(`/admin/exercises/${id}`),
    onSuccess: async (r) => {
      toast.success(t(r.result === 'archived' ? 'admin.deletedArchived' : 'admin.deletedHard'));
      await invalidate();
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const used = !!exercise && exercise.logCount > 0;
  return (
    <Modal open={!!exercise} onClose={onClose} title={exercise ? t('admin.deleteConfirm', { name: exercise.name }) : ''}>
      <p className="text-sm text-ink-2">{t(used ? 'admin.deleteConfirmUsed' : 'admin.deleteConfirmUnused')}</p>
      <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button variant="danger" loading={del.isPending} onClick={() => exercise && del.mutate(exercise.id)}>
          <Trash2 className="size-4" aria-hidden />
          {t('common.delete')}
        </Button>
      </div>
    </Modal>
  );
}
