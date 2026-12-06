import { Check, Plus, X } from 'lucide-react';
import { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CustomIcon } from '../api/types';
import { useI18n } from '../i18n/I18nProvider';
import { AddIconDialog, customIconName, DeleteIconDialog, useCustomIcons } from './CustomIcons';
import { customIconId, DEFAULT_EXERCISE_ICON, EXERCISE_ICON_GROUPS, ExerciseIcon, exerciseIconLabel } from './ExerciseIcon';
import { cx } from './ui';

const tile = (checked: boolean) =>
  cx(
    'flex h-full flex-col items-center gap-1.5 rounded-[14px] border-[1.5px] px-1 py-2 text-center transition-colors',
    'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary',
    checked ? 'border-primary bg-surface-2/60 ring-1 ring-primary' : 'border-border bg-surface hover:border-border-strong hover:bg-surface-2',
  );
const grid = 'grid grid-cols-3 gap-2 min-[400px]:grid-cols-4 sm:grid-cols-5 md:grid-cols-6';

/**
 * Icon grid for the create/edit exercise form (admins only): one radio group (arrow keys move through every
 * icon), split into labelled sections, with a preview of the current choice. Icons added by admins come last,
 * followed by "+ Add new icon". An unknown stored key shows the default icon in the preview and leaves every
 * tile unchecked, so nothing changes unless the admin picks one.
 */
export function ExerciseIconPicker({ value, onChange }: { value: string; onChange: (icon: string) => void }) {
  const { t, lang } = useI18n();
  const id = useId();
  const icons = useCustomIcons();
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<CustomIcon | null>(null);
  const custom = icons.data ?? [];
  const selectedCustom = customIconId(value) ? custom.find((i) => i.key === value) : undefined;
  const label = selectedCustom ? customIconName(selectedCustom, lang) : t(exerciseIconLabel(value));

  const radio = (key: string, checked: boolean, content: React.ReactNode, extra?: React.ReactNode) => (
    <div key={key} className="relative">
      <label className="block h-full cursor-pointer">
        <input type="radio" name={`${id}-icon`} value={key} checked={checked} onChange={() => onChange(key)} className="peer sr-only" />
        <span className={tile(checked)}>{content}</span>
      </label>
      {checked && (
        <Check className="pointer-events-none absolute -end-1 -top-1 size-4 rounded-full bg-primary p-0.5 text-white" strokeWidth={3} aria-hidden />
      )}
      {extra}
    </div>
  );

  return (
    <fieldset aria-describedby={`${id}-hint`}>
      <legend className="mb-2 text-sm font-medium text-ink">{t('admin.icon')}</legend>
      <div className="mb-3 flex items-center gap-3 rounded-[20px] bg-surface-2 p-3.5" aria-live="polite">
        <ExerciseIcon icon={value} size="lg" />
        <div className="min-w-0">
          <p className="text-xs text-muted">{t('admin.iconSelected')}</p>
          <p className="truncate font-semibold text-ink">{label}</p>
          <p id={`${id}-hint`} className="text-xs text-muted">
            {t('admin.iconHint')}
          </p>
        </div>
      </div>
      <div className="space-y-3">
        {EXERCISE_ICON_GROUPS.map((group) => (
          <div key={group.label} role="group" aria-labelledby={`${id}-${group.label}`}>
            <p id={`${id}-${group.label}`} className="mb-1.5 text-xs font-semibold tracking-wide text-muted">
              {t(group.label)}
            </p>
            <div className={grid}>
              {group.keys.map((key) => {
                const checked = value === key;
                return radio(
                  key,
                  checked,
                  <>
                    <ExerciseIcon icon={key} size="sm" solid={checked} />
                    <span className={cx('text-[11px] leading-tight', checked ? 'font-semibold text-ink' : 'text-ink-2')}>{t(exerciseIconLabel(key))}</span>
                  </>,
                );
              })}
            </div>
          </div>
        ))}
        <div role="group" aria-labelledby={`${id}-custom`} data-testid="custom-icons">
          <p id={`${id}-custom`} className="mb-1.5 text-xs font-semibold tracking-wide text-muted">
            {t('icon.group.custom')}
          </p>
          <div className={grid}>
            {custom.map((icon) => {
              const checked = value === icon.key;
              const name = customIconName(icon, lang);
              return radio(
                icon.key,
                checked,
                <>
                  <ExerciseIcon icon={icon.key} size="sm" solid={checked} />
                  <span className={cx('line-clamp-2 text-[11px] leading-tight break-words', checked ? 'font-semibold text-ink' : 'text-ink-2')}>{name}</span>
                </>,
                <button
                  type="button"
                  onClick={() => setDeleting(icon)}
                  aria-label={t('icon.deleteNamed', { name })}
                  title={t('icon.deleteNamed', { name })}
                  className="absolute -start-1 -top-1 inline-flex size-5 items-center justify-center rounded-full border border-border bg-surface text-muted shadow-sm hover:text-danger focus-visible:outline-2 focus-visible:outline-primary"
                >
                  <X className="size-3" aria-hidden />
                </button>,
              );
            })}
            <button
              type="button"
              onClick={() => setAdding(true)}
              data-testid="add-icon"
              className="flex h-full min-h-[68px] flex-col items-center justify-center gap-1.5 rounded-[14px] border-[1.5px] border-dashed border-border-strong bg-surface px-1 py-2 text-center text-ink-2 transition-colors hover:border-primary hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              <span className="inline-flex size-8 items-center justify-center rounded-full bg-surface-2">
                <Plus className="size-[18px]" aria-hidden />
              </span>
              <span className="text-[11px] leading-tight font-medium">{t('icon.add')}</span>
            </button>
          </div>
        </div>
      </div>
      {/* Outside the exercise form: the upload dialog has a form of its own, and forms cannot nest. */}
      {createPortal(
        <>
      <AddIconDialog open={adding} onClose={() => setAdding(false)} onAdded={(icon) => onChange(icon.key)} />
      <DeleteIconDialog
        icon={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={(replacedWith) => {
          // The form's own choice follows the server's reassignment.
          if (deleting && value === deleting.key) onChange(replacedWith ?? DEFAULT_EXERCISE_ICON);
        }}
      />
        </>,
        document.body,
      )}
    </fieldset>
  );
}
