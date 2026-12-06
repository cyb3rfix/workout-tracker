import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { fieldErrors } from '../api/client';
import type { LogEntry } from '../api/types';
import { useI18n } from '../i18n/I18nProvider';
import { uuid } from '../lib/uuid';
import { checkCount } from '../lib/validate';
import { repo, savedOffline } from '../offline/repo';
import { invalidateLogData } from '../pages/DashboardPage';
import { Alert, Button, Field, Input, Modal, Select, Textarea } from './ui';
import { useToast } from './Toast';

/** `YYYY-MM-DD` ± n days, computed on the calendar date alone (no timezone involved). */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

type Props =
  | { mode: 'add'; open: boolean; onClose: () => void; defaultDate: string }
  | { mode: 'edit'; open: boolean; onClose: () => void; entry: LogEntry | null };

/**
 * Logs a workout for any day from the account's first day to today, or edits an existing entry.
 * Dates stay `YYYY-MM-DD` strings in the user's timezone; the server re-checks the range and that
 * the exercise was available that day.
 */
export function PastWorkoutDialog(props: Props) {
  const { t } = useI18n();
  const title = props.mode === 'add' ? t('past.title') : t('entries.editTitle');
  const formKey = props.mode === 'add' ? props.defaultDate : props.entry?.id;
  const show = props.open && (props.mode === 'add' || !!props.entry);
  return (
    <Modal open={show} onClose={props.onClose} title={title}>
      {show && <PastWorkoutForm key={formKey} {...props} />}
    </Modal>
  );
}

function PastWorkoutForm(props: Props) {
  const { t, errorMessage, formatDay, formatNumber } = useI18n();
  const toast = useToast();
  const qc = useQueryClient();
  const entry = props.mode === 'edit' ? props.entry : null;

  const [date, setDate] = useState(entry?.date ?? (props.mode === 'add' ? props.defaultDate : ''));
  const [exerciseId, setExerciseId] = useState(entry?.exerciseId ?? '');
  const [reps, setReps] = useState(entry ? String(entry.reps) : '');
  const [note, setNote] = useState(entry?.note ?? '');
  const [errors, setErrors] = useState<{ date?: string; exerciseId?: string; reps?: string; note?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [savedCount, setSavedCount] = useState(0);
  const requestId = useRef(uuid());
  const repsRef = useRef<HTMLInputElement>(null);

  const validDate = isDay(date);
  const day = useQuery({
    queryKey: ['logs', 'exercises', date],
    queryFn: () => repo.exercisesOn(date),
    enabled: validDate,
    placeholderData: keepPreviousData,
  });
  const range = day.data ? { from: day.data.from, to: day.data.to } : null;
  const outOfRange = !!range && validDate && (date > range.to || date < range.from);
  const options = day.data?.date === date ? day.data.exercises : [];
  const chosen = options.find((e) => e.id === exerciseId);

  // Changing the day can make the chosen exercise unavailable; drop it rather than send a doomed request.
  useEffect(() => {
    if (day.data?.date === date && exerciseId && !day.data.exercises.some((e) => e.id === exerciseId)) setExerciseId('');
  }, [day.data, date, exerciseId]);

  const create = useMutation({
    mutationFn: (body: { date: string; exerciseId: string; reps: number; note: string | null; clientRequestId: string }) =>
      repo.createLog(body),
    onSuccess: async (_res, vars) => {
      requestId.current = uuid();
      const name = options.find((e) => e.id === vars.exerciseId)?.name ?? '';
      toast.success(t('past.saved', { reps: formatNumber(vars.reps), name, date: formatDay(vars.date) }) + (savedOffline() ? ` ${t('sync.savedLocally')}` : ''));
      // Keep the day and exercise so the next entry of a multi-day catch-up is quick.
      setReps('');
      setNote('');
      setSavedCount((n) => n + 1);
      repsRef.current?.focus();
      await invalidateLogData(qc);
    },
    onError: onFail,
  });

  const update = useMutation({
    mutationFn: (body: Partial<{ date: string; exerciseId: string; reps: number; note: string | null }>) =>
      repo.updateLog(entry!.id, body),
    onSuccess: async () => {
      toast.success(t('log.updated'));
      await invalidateLogData(qc);
      props.onClose();
    },
    onError: onFail,
  });

  function onFail(err: unknown) {
    const fe = fieldErrors(err);
    if (fe.reps || fe.note || fe.date || fe.exerciseId) setErrors(fe);
    else setFormError(errorMessage(err));
    void qc.invalidateQueries({ queryKey: ['logs', 'exercises'] });
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const next: typeof errors = {};
    if (!validDate) next.date = t('validation.required');
    else if (range && date > range.to) next.date = t('past.dateFuture');
    else if (range && date < range.from) next.date = t('past.dateBefore', { from: formatDay(range.from) });
    if (!exerciseId || !chosen) next.exerciseId = t('past.exerciseRequired');
    const r = checkCount(reps);
    if (r) next.reps = t(r);
    if (note.trim().length > 280) next.note = t('validation.note');
    setErrors(next);
    if (Object.keys(next).length) return;

    const body = { date, exerciseId, reps: Number(reps), note: note.trim() || null };
    if (!entry) return create.mutate({ ...body, clientRequestId: requestId.current });
    // Send only what changed, so an untouched day or exercise is never re-validated.
    const changes = Object.fromEntries(
      Object.entries(body).filter(([k, v]) => v !== (k === 'note' ? entry.note || null : entry[k as keyof typeof body])),
    );
    if (!Object.keys(changes).length) return props.onClose();
    update.mutate(changes);
  };

  const pending = create.isPending || update.isPending;

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {props.mode === 'add' && <p className="text-sm text-muted">{t('past.intro')}</p>}
      {formError && <Alert>{formError}</Alert>}
      {savedCount > 0 && (
        <p role="status" className="flex items-center gap-1.5 rounded-[14px] bg-success-bg px-3 py-2.5 text-sm text-success">
          <CircleCheck className="size-4 shrink-0" aria-hidden />
          {t('past.savedCount', { n: formatNumber(savedCount) })}
        </p>
      )}

      <Field
        label={t('past.date')}
        error={errors.date ?? (outOfRange ? (date > range!.to ? t('past.dateFuture') : t('past.dateBefore', { from: formatDay(range!.from) })) : undefined)}
        hint={range ? t('past.dateHint', { from: formatDay(range.from) }) : undefined}
      >
        {(id, d) => (
          <Input
            id={id}
            aria-describedby={d}
            invalid={!!errors.date || outOfRange}
            type="date"
            dir="ltr"
            required
            min={range?.from}
            max={range?.to}
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              setErrors((x) => ({ ...x, date: undefined }));
            }}
          />
        )}
      </Field>

      <Field
        label={t('past.exercise')}
        error={errors.exerciseId}
        hint={chosen ? t('past.targetThen', { n: formatNumber(chosen.dailyTarget) }) : undefined}
      >
        {(id, d) => (
          <Select
            id={id}
            aria-describedby={d}
            aria-invalid={!!errors.exerciseId || undefined}
            value={exerciseId}
            disabled={!validDate || outOfRange || day.isFetching}
            onChange={(e) => {
              setExerciseId(e.target.value);
              setErrors((x) => ({ ...x, exerciseId: undefined }));
            }}
          >
            <option value="">{validDate && !outOfRange && day.data?.date === date && !options.length ? t('past.noExercises') : t('past.chooseExercise')}</option>
            {options.map((ex) => (
              <option key={ex.id} value={ex.id}>
                {ex.name}
              </option>
            ))}
          </Select>
        )}
      </Field>

      <Field label={t('past.reps')} error={errors.reps}>
        {(id, d) => (
          <Input
            ref={repsRef}
            id={id}
            aria-describedby={d}
            invalid={!!errors.reps}
            type="number"
            inputMode="numeric"
            min={1}
            max={10000}
            step={1}
            dir="ltr"
            className="num"
            value={reps}
            onChange={(e) => setReps(e.target.value)}
            onKeyDown={(e) => {
              if (['e', 'E', '+', '-', '.', ','].includes(e.key)) e.preventDefault();
            }}
          />
        )}
      </Field>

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

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="secondary" onClick={props.onClose} disabled={pending}>
          {savedCount > 0 ? t('common.close') : t('common.cancel')}
        </Button>
        <Button type="submit" loading={pending}>
          {props.mode === 'add' ? t('past.save') : t('common.save')}
        </Button>
      </div>
    </form>
  );
}
