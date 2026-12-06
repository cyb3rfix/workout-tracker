import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ImageUp } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import type { CustomIcon } from '../api/types';
import { useI18n } from '../i18n/I18nProvider';
import type { MessageKey } from '../i18n/messages';
import { DEFAULT_EXERCISE_ICON, EXERCISE_ICON_GROUPS, exerciseIconLabel } from './ExerciseIcon';
import { useToast } from './Toast';
import { Alert, Button, Field, Input, Modal, ModalActions, Select } from './ui';

/*
 * Icons an admin uploads for exercises. The server validates and cleans every file (type from the bytes,
 * size, dimensions, SVG allow-list); the checks here only give a quick answer before uploading.
 */

/** Must match the server (lib/images.ts). */
export const ICON_MAX_BYTES = 128 * 1024;
const ACCEPT = '.svg,.png,.webp,image/svg+xml,image/png,image/webp';
const TYPES = ['image/svg+xml', 'image/png', 'image/webp'];

export const ICONS_KEY = ['icons'] as const;

/** Every custom icon (any signed-in account can list them, since users see them on their exercises). */
export function useCustomIcons() {
  return useQuery({
    queryKey: ICONS_KEY,
    queryFn: () => api.get<{ items: CustomIcon[] }>('/icons').then((r) => r.items),
    staleTime: 60_000,
  });
}

export function customIconName(icon: CustomIcon, lang: string) {
  return lang === 'ar' ? icon.nameAr : icon.nameEn;
}

function toBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

const iconError = (code: string): MessageKey | null =>
  ['ICON_TYPE', 'ICON_TOO_LARGE', 'ICON_CORRUPT', 'ICON_DIMENSIONS', 'ICON_UNSAFE', 'ICON_LIMIT', 'ICON_EXISTS', 'ICON_IN_USE'].includes(code)
    ? (`error.${code}` as MessageKey)
    : null;

type Errors = Partial<Record<'nameAr' | 'nameEn' | 'file', string>>;

/** "+ Add new icon": names in both languages, one file, a live preview. Calls `onAdded` with the new icon. */
export function AddIconDialog({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: (icon: CustomIcon) => void }) {
  const { t, errorMessage } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  const [nameAr, setNameAr] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  // The browser could not show the chosen file: no broken image in the preview (the server judges the file).
  const [unreadable, setUnreadable] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);

  // Fresh form every time it opens.
  useEffect(() => {
    if (!open) return;
    setNameAr('');
    setNameEn('');
    setFile(null);
    setErrors({});
    setFormError(null);
  }, [open]);

  // The preview is the file as a data: URL in an <img> (an SVG cannot run anything there). Not a blob: URL,
  // which the page's Content-Security-Policy does not allow for images. The file is at most 128 KB.
  useEffect(() => {
    setUnreadable(false);
    setPreview(null);
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setPreview(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => setUnreadable(true);
    reader.readAsDataURL(file);
    return () => reader.abort();
  }, [file]);

  const add = useMutation({
    mutationFn: async () => api.post<{ icon: CustomIcon }>('/admin/icons', { nameAr: nameAr.trim(), nameEn: nameEn.trim(), data: await toBase64(file!) }),
    onSuccess: ({ icon }) => {
      // Shown at once in every picker, without a reload.
      qc.setQueryData<CustomIcon[]>(ICONS_KEY, (list) => [...(list ?? []).filter((i) => i.id !== icon.id), icon]);
      void qc.invalidateQueries({ queryKey: ICONS_KEY });
      toast.success(t('icon.added'));
      onAdded(icon);
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'ICON_EXISTS') {
        // The same image is already there: use that one.
        const existing = (err.details as unknown as { icon?: CustomIcon } | undefined)?.icon;
        if (existing) {
          qc.setQueryData<CustomIcon[]>(ICONS_KEY, (list) => (list?.some((i) => i.id === existing.id) ? list : [...(list ?? []), existing]));
          toast.success(t('error.ICON_EXISTS'));
          onAdded(existing);
          onClose();
          return;
        }
      }
      const key = err instanceof ApiError ? iconError(err.code) : null;
      if (key && err instanceof ApiError && err.code !== 'ICON_LIMIT') return setErrors({ file: t(key) });
      if (err instanceof ApiError && err.details?.length && err.code === 'VALIDATION_ERROR') {
        const fe: Errors = {};
        for (const d of err.details) if (d.path === 'nameAr' || d.path === 'nameEn' || d.path === 'file') fe[d.path] = d.message;
        if (Object.keys(fe).length) return setErrors(fe);
      }
      setFormError(key ? t(key) : errorMessage(err));
    },
  });

  const pick = (f: File | null) => {
    setErrors((e) => ({ ...e, file: undefined }));
    if (!f) return setFile(null);
    if (f.type && !TYPES.includes(f.type)) {
      setFile(null);
      return setErrors((e) => ({ ...e, file: t('error.ICON_TYPE') }));
    }
    if (f.size > ICON_MAX_BYTES) {
      setFile(null);
      return setErrors((e) => ({ ...e, file: t('error.ICON_TOO_LARGE') }));
    }
    setFile(f);
  };

  const validName = (v: string) => v.trim().length >= 1 && v.trim().length <= 40 && !/[<>\u0000-\u001f]/.test(v);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    // This form opens from inside the exercise form; React passes the submit up to it otherwise.
    e.stopPropagation();
    setFormError(null);
    const v: Errors = {};
    if (!validName(nameAr)) v.nameAr = t('icon.nameInvalid');
    if (!validName(nameEn)) v.nameEn = t('icon.nameInvalid');
    if (!file) v.file = errors.file ?? t('icon.fileRequired');
    setErrors(v);
    if (Object.keys(v).length) return;
    add.mutate();
  };

  return (
    <Modal open={open} onClose={onClose} title={t('icon.addTitle')}>
      <form onSubmit={submit} noValidate className="space-y-4" data-testid="add-icon-form">
        {formError && <Alert>{formError}</Alert>}
        <Field label={t('icon.nameAr')} error={errors.nameAr}>
          {(id, d) => (
            <Input id={id} aria-describedby={d} dir="rtl" lang="ar" maxLength={40} invalid={!!errors.nameAr} value={nameAr} onChange={(e) => setNameAr(e.target.value)} />
          )}
        </Field>
        <Field label={t('icon.nameEn')} error={errors.nameEn}>
          {(id, d) => (
            <Input id={id} aria-describedby={d} dir="ltr" lang="en" maxLength={40} invalid={!!errors.nameEn} value={nameEn} onChange={(e) => setNameEn(e.target.value)} />
          )}
        </Field>
        <Field label={t('icon.file')} error={errors.file} hint={t('icon.fileHint')}>
          {(id, d) => (
            <input
              id={id}
              aria-describedby={d}
              type="file"
              accept={ACCEPT}
              onChange={(e) => pick(e.target.files?.[0] ?? null)}
              className="block w-full text-sm text-ink-2 file:me-3 file:rounded-full file:border-0 file:bg-surface-2 file:px-4 file:py-2 file:text-sm file:font-medium file:text-ink hover:file:bg-border"
            />
          )}
        </Field>
        <div className="flex items-center gap-3 rounded-[20px] bg-surface-2 p-3.5" aria-live="polite">
          <span className="inline-flex size-14 shrink-0 items-center justify-center rounded-[18px] bg-surface text-muted">
            {preview && !unreadable ? (
              <img src={preview} alt="" className="size-8 object-contain" data-testid="icon-preview" onError={() => setUnreadable(true)} />
            ) : (
              <ImageUp className="size-6" aria-hidden />
            )}
          </span>
          <div className="min-w-0 text-sm">
            <p className="text-xs text-muted">{t('icon.preview')}</p>
            <p className="truncate font-semibold text-ink">{(nameEn.trim() || nameAr.trim()) ? `${nameAr.trim()}${nameAr.trim() && nameEn.trim() ? ' · ' : ''}${nameEn.trim()}` : t('icon.previewEmpty')}</p>
          </div>
        </div>
        <ModalActions>
          <Button type="button" variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" loading={add.isPending}>
            {t('common.save')}
          </Button>
        </ModalActions>
      </form>
    </Modal>
  );
}

/**
 * Deletes a custom icon. An icon used by exercises is never removed silently: the server refuses and lists
 * them, and the admin picks the icon they switch to. The exercises themselves are never deleted.
 */
export function DeleteIconDialog({ icon, onClose, onDeleted }: { icon: CustomIcon | null; onClose: () => void; onDeleted: (replacedWith: string | null) => void }) {
  const { t, lang, errorMessage } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  const icons = useCustomIcons();
  const [inUse, setInUse] = useState<{ id: string; name: string; deleted: boolean }[] | null>(null);
  const [replacement, setReplacement] = useState<string>(DEFAULT_EXERCISE_ICON);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setInUse(null);
    setError(null);
    setReplacement(DEFAULT_EXERCISE_ICON);
  }, [icon]);

  const del = useMutation({
    mutationFn: (replaceWith: string | null) =>
      api.delete<{ deleted: string; replaced: number }>(`/admin/icons/${icon!.id}${replaceWith ? `?replaceWith=${encodeURIComponent(replaceWith)}` : ''}`),
    onSuccess: async (r, replaceWith) => {
      qc.setQueryData<CustomIcon[]>(ICONS_KEY, (list) => list?.filter((i) => i.id !== icon!.id));
      await Promise.all([qc.invalidateQueries({ queryKey: ICONS_KEY }), r.replaced ? qc.invalidateQueries({ queryKey: ['admin'] }) : null]);
      toast.success(t('icon.deleted'));
      onDeleted(replaceWith);
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'ICON_IN_USE') {
        const list = (err.details as unknown as { exercises?: { id: string; name: string; deleted: boolean }[] } | undefined)?.exercises ?? [];
        setInUse(list);
        return;
      }
      setError(errorMessage(err));
    },
  });

  const others = (icons.data ?? []).filter((i) => i.id !== icon?.id);
  return (
    <Modal open={!!icon} onClose={onClose} title={t('icon.deleteTitle', { name: icon ? customIconName(icon, lang) : '' })}>
      {error && <Alert className="mb-4">{error}</Alert>}
      {inUse ? (
        <div className="space-y-4 text-sm" data-testid="icon-in-use">
          <p className="text-ink-2">{t('icon.inUse', { n: inUse.length })}</p>
          <ul className="list-disc space-y-0.5 ps-5 text-ink">
            {inUse.map((e) => (
              <li key={e.id}>
                {e.name}
                {e.deleted && <span className="text-muted"> ({t('icon.exerciseDeleted')})</span>}
              </li>
            ))}
          </ul>
          <Field label={t('icon.replaceWith')}>
            {(id) => (
              <Select id={id} value={replacement} onChange={(e) => setReplacement(e.target.value)}>
                {EXERCISE_ICON_GROUPS.flatMap((g) => g.keys).map((k) => (
                  <option key={k} value={k}>
                    {t(exerciseIconLabel(k))}
                  </option>
                ))}
                {others.map((i) => (
                  <option key={i.id} value={i.key}>
                    {customIconName(i, lang)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
      ) : (
        <p className="text-[15px] text-ink-2">{t('icon.deleteBody')}</p>
      )}
      <ModalActions>
        <Button variant="outline" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button variant="danger" loading={del.isPending} onClick={() => del.mutate(inUse ? replacement : null)}>
          {inUse ? t('icon.replaceAndDelete') : t('common.delete')}
        </Button>
      </ModalActions>
    </Modal>
  );
}
