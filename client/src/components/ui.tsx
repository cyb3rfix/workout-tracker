import { Check, ChevronDown, CircleAlert, CircleCheck, Info, LoaderCircle, TriangleAlert, X } from 'lucide-react';
import {
  forwardRef,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { useI18n } from '../i18n/I18nProvider';
import { WaveArt } from './Logo';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

/*
 * Shared components in "The Wave" style (docs/reference/design-brief.md §6). Colours come only from tokens (index.css).
 */

type Variant = 'primary' | 'ink' | 'secondary' | 'outline' | 'ghost' | 'danger';
const variants: Record<Variant, string> = {
  primary: 'bg-primary text-on-primary hover:bg-primary-hover',
  ink: 'bg-ink text-on-ink hover:opacity-90',
  // Outline and secondary are the same quiet pill: transparent, 1.5px border-strong.
  secondary: 'border-[1.5px] border-border-strong text-ink hover:bg-surface-2',
  outline: 'border-[1.5px] border-border-strong text-ink hover:bg-surface-2',
  ghost: 'text-ink-2 hover:bg-surface-2 hover:text-ink',
  danger: 'bg-danger text-on-primary hover:opacity-90',
};

/** Shared press/disabled behaviour for every clickable surface. */
export const pressable =
  'transition-[background-color,border-color,color,box-shadow,scale,opacity] duration-(--dur-hover) ease-smooth active:scale-[0.97] active:duration-(--dur-press) disabled:pointer-events-none disabled:opacity-50';

export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; loading?: boolean; size?: 'sm' | 'md' | 'lg' }
>(function Button({ variant = 'primary', loading, size = 'md', className, children, disabled, ...props }, ref) {
  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-full font-semibold whitespace-nowrap',
        pressable,
        size === 'sm' ? 'h-[38px] px-4 text-sm' : size === 'lg' ? 'h-[52px] px-7 text-base' : 'h-[46px] px-5 text-[15px]',
        variants[variant],
        className,
      )}
      {...props}
    >
      {loading && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
});

/** A round button holding only an icon. `label` is required: it is the accessible name. */
export const IconButton = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { label: string; variant?: 'ghost' | 'secondary'; size?: 'sm' | 'md' }
>(function IconButton({ label, variant = 'ghost', size = 'md', className, children, ...props }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      className={cx(
        'inline-flex shrink-0 items-center justify-center rounded-full',
        pressable,
        size === 'sm' ? 'size-9' : 'size-[46px]',
        variant === 'secondary' ? 'border-[1.5px] border-border text-ink hover:border-border-strong hover:bg-surface-2' : 'text-muted hover:bg-surface-2 hover:text-ink',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
});

const inputBase =
  'w-full rounded-[14px] border-[1.5px] bg-bg px-4 text-[15px] text-ink placeholder:text-muted transition-[border-color,box-shadow,background-color] duration-(--dur-ui) hover:border-border-strong focus:border-primary focus:shadow-focus focus:outline-none disabled:opacity-60';

interface FieldProps {
  label: string;
  error?: string;
  hint?: string;
  optional?: boolean;
  /** Settings row (§8): label at the start, control at the end; rows are separated by the parent. */
  row?: boolean;
  children: (id: string, describedBy: string | undefined) => ReactNode;
}

export function Field({ label, error, hint, optional, row, children }: FieldProps) {
  const id = useId();
  const { t } = useI18n();
  const describedBy = error ? `${id}-err` : hint ? `${id}-hint` : undefined;
  return (
    <div className={row ? 'grid gap-2 py-4 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)] sm:gap-6' : 'space-y-2'}>
      <label htmlFor={id} className={cx('block font-semibold', row ? 'text-[15px] text-ink sm:pt-3' : 'text-[13px] text-ink-2')}>
        {label}
        {optional && <span className="ms-1 font-normal text-muted">({t('common.optional')})</span>}
      </label>
      <div className="min-w-0 space-y-2">
      {children(id, describedBy)}
      {error ? (
        <p id={`${id}-err`} className="flex items-center gap-1.5 text-xs font-semibold text-danger">
          <CircleAlert className="size-3.5 shrink-0" aria-hidden />
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted">
          {hint}
        </p>
      ) : null}
      </div>
    </div>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }>(
  function Input({ invalid, className, ...props }, ref) {
    return (
      <input
        ref={ref}
        aria-invalid={invalid || undefined}
        className={cx(inputBase, 'h-[46px]', invalid ? 'border-danger focus:border-danger' : 'border-border', className)}
        {...props}
      />
    );
  },
);

export function Textarea({ invalid, className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }) {
  return (
    <textarea
      aria-invalid={invalid || undefined}
      className={cx(inputBase, 'min-h-22 py-3', invalid ? 'border-danger' : 'border-border', className)}
      {...props}
    />
  );
}

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={cx('relative block', className)}>
      <select className={cx(inputBase, 'h-[46px] appearance-none border-border pe-10')} {...props} />
      <ChevronDown className="pointer-events-none absolute inset-y-0 end-3.5 my-auto size-4 text-muted" aria-hidden />
    </span>
  );
}

/** Native checkbox (keeps keyboard, form and label behaviour) drawn in the brand style. */
export const Checkbox = forwardRef<HTMLInputElement, Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { tone?: 'accent' | 'danger' }>(
  function Checkbox({ tone = 'accent', className, ...props }, ref) {
    return (
      <span className={cx('relative inline-flex size-5 shrink-0', className)}>
        <input
          ref={ref}
          type="checkbox"
          className={cx(
            'peer size-5 cursor-pointer appearance-none rounded-md border-[1.5px] border-border-strong bg-bg transition-[background-color,border-color,scale] duration-(--dur-ui) hover:border-muted active:scale-90',
            tone === 'danger' ? 'checked:border-danger checked:bg-danger' : 'checked:border-primary checked:bg-primary',
          )}
          {...props}
        />
        <Check
          className="pointer-events-none absolute inset-0 m-auto size-3.5 scale-50 text-on-primary opacity-0 transition-[opacity,scale] duration-(--dur-ui) ease-pop peer-checked:scale-100 peer-checked:opacity-100"
          strokeWidth={3}
          aria-hidden
        />
      </span>
    );
  },
);

/** Surface card: 1px border, radius 28, padding 28 (pass `flush` to lay out rows edge to edge). */
export function Card({ className, children, flush }: { className?: string; children: ReactNode; flush?: boolean }) {
  return <div className={cx('rounded-[28px] border border-border bg-surface', !flush && 'p-5 sm:p-7', className)}>{children}</div>;
}

/** Fraunces card title (26px). */
export function CardTitle({ children, id, className }: { children: ReactNode; id?: string; className?: string }) {
  return (
    <h2 id={id} className={cx('font-display text-[1.375rem] leading-tight text-ink sm:text-[1.625rem]', className)}>
      {children}
    </h2>
  );
}

/**
 * The signature title "Word, *italic.*": text before a `|` is regular, after it is the italic light word
 * in --primary. Messages carry the split (e.g. "Progress,|so far."), so both languages keep the pattern.
 */
export function WaveTitle({ text }: { text: string }) {
  const i = text.indexOf('|');
  if (i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)} <em>{text.slice(i + 1)}</em>
    </>
  );
}

/** Page header (§7.1): eyebrow + Fraunces 60px title; page actions sit at the end of the title row. */
/** Tab title (§9 step 8): "Progress, so far. · Workout Tracker"; back to the app name when the page goes. */
export function useDocumentTitle(title?: string) {
  const { t } = useI18n();
  const app = t('app.name');
  useEffect(() => {
    document.title = title ? `${title.replace('|', ' ').replace(/\s+/g, ' ').trim()} · ${app}` : app;
    return () => {
      document.title = app;
    };
  }, [title, app]);
}

export function PageHeader({
  title,
  subtitle,
  actions,
  eyebrow,
}: {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  eyebrow?: ReactNode;
}) {
  useDocumentTitle(title);
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div className="min-w-0">
        {eyebrow && <p className="eyebrow mb-3">{eyebrow}</p>}
        <h1 className="font-display text-[2.5rem] leading-[1.02] text-ink [overflow-wrap:anywhere] min-[900px]:text-[3.75rem]">
          <WaveTitle text={title} />
        </h1>
        {subtitle && <p className="mt-3 text-[15px] text-ink-2">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/** Section heading inside a page (Fraunces), optional trailing content (counts, actions). */
export function SectionTitle({ children, aside, id }: { children: ReactNode; aside?: ReactNode; id?: string }) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <h2 id={id} className="font-display text-[1.375rem] leading-tight text-ink sm:text-[1.625rem]">
        {children}
      </h2>
      {aside}
    </div>
  );
}

type Tone = 'accent' | 'success' | 'warning';
const fills: Record<Tone, string> = { accent: 'bg-primary', success: 'bg-primary', warning: 'bg-danger' };

/** Thin progress line (4px by default). */
export function ProgressBar({ value, tone = 'accent', label, size = 'md' }: { value: number; tone?: Tone; label: string; size?: 'sm' | 'md' }) {
  const pct = Math.max(0, Math.min(100, value));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cx('w-full overflow-hidden rounded-full bg-surface-2', size === 'sm' ? 'h-[3px]' : 'h-1')}
    >
      <div className={cx('wt-bar h-full w-full rounded-full', fills[tone])} style={{ '--p': pct } as CSSProperties} />
    </div>
  );
}

/**
 * Rep blocks (§1, §6) — they replace the progress ring. One block per `per` reps of the target (max 12).
 * Past the goal every block fills and the last one turns --accent (achievement).
 */
export function RepBlocks({
  done,
  target,
  label,
  onHero,
  per = 5,
  max = 12,
  className,
}: {
  done: number;
  target: number;
  label: string;
  onHero?: boolean;
  per?: number;
  max?: number;
  className?: string;
}) {
  const count = Math.max(1, Math.min(max, Math.ceil(target / per)));
  const filled = target > 0 ? Math.min(count, Math.floor((done / target) * count + 1e-9)) : 0;
  const beyond = target > 0 && done > target;
  const pct = target > 0 ? Math.min(100, Math.round((done / target) * 100)) : 0;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cx('flex gap-1.5', className)}
    >
      {Array.from({ length: count }, (_, i) => {
        const on = i < filled;
        const bonus = beyond && i === count - 1;
        return (
          <span
            key={i}
            className={cx(
              'flex-1 rounded-[5px] transition-colors duration-(--dur-progress)',
              onHero ? 'h-3.5' : 'h-3',
              bonus ? 'bg-accent' : on ? (onHero ? 'bg-on-hero' : 'bg-primary') : onHero ? 'bg-on-hero/20' : 'bg-surface-2',
            )}
          />
        );
      })}
    </div>
  );
}

type BadgeTone = 'success' | 'accent' | 'neutral' | 'warning' | 'danger' | 'achievement' | 'done';
const badgeTones: Record<BadgeTone, string> = {
  success: 'bg-success-bg text-success',
  accent: 'bg-surface-2 text-primary',
  done: 'bg-surface-2 text-primary',
  neutral: 'bg-surface-2 text-ink-2',
  warning: 'bg-danger-bg text-danger',
  danger: 'bg-danger-bg text-danger',
  achievement: 'bg-accent text-on-accent',
};

/** Chip (§6): pill, 12–13px, weight 700. Achievement chips carry the ✦ mark; every chip has a text label. */
export function Badge({ tone, children, className }: { tone: BadgeTone; children: ReactNode; icon?: boolean; className?: string }) {
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1 rounded-full px-3 py-[5px] text-xs leading-none font-bold whitespace-nowrap',
        badgeTones[tone],
        className,
      )}
    >
      {tone === 'achievement' && <span aria-hidden>✦</span>}
      {children}
    </span>
  );
}

export function Spinner({ label }: { label?: string }) {
  const { t } = useI18n();
  return (
    <div role="status" className="flex items-center justify-center gap-2 py-12 text-sm text-muted">
      <LoaderCircle className="size-5 animate-spin text-primary" aria-hidden />
      {label ?? t('common.loading')}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cx('wt-skeleton rounded-[20px] bg-surface-2', className)} />;
}

/**
 * A number that animates when it changes: the new value rolls into place. The text is always the real value
 * (nothing counts up or lags behind), and the first render does not animate.
 */
export function Ticker({ value, className }: { value: ReactNode; className?: string }) {
  // Animate only once the value differs from the one first shown: a class added to an existing span would
  // replay the animation on unrelated re-renders, while a new key gives a fresh element per value.
  const initial = useRef(String(value));
  const changed = String(value) !== initial.current;
  return (
    <span key={String(value)} className={cx(changed && 'wt-tick', className)}>
      {value}
    </span>
  );
}

/** Empty state (§8): wave line art, a Fraunces sentence, a short explanation, one primary action. */
export function EmptyState({ title, body, icon, action }: { title: string; body?: string; icon?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
      <div className="mb-5 text-scale-3">{icon ?? <WaveArt className="h-9 w-12" strokeWidth={4} />}</div>
      <h3 className="font-display text-2xl leading-tight text-ink">
        <WaveTitle text={title} />
      </h3>
      {body && <p className="mt-2 max-w-sm text-sm text-ink-2">{body}</p>}
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t, errorMessage } = useI18n();
  return (
    <div role="alert" className="flex flex-col items-center justify-center px-6 py-12 text-center">
      <div className="mb-4 flex size-12 items-center justify-center rounded-full bg-danger-bg text-danger">
        <CircleAlert className="size-6" aria-hidden />
      </div>
      <p className="max-w-sm text-sm text-ink">{errorMessage(error)}</p>
      {onRetry && (
        <Button variant="outline" size="sm" className="mt-5" onClick={onRetry}>
          {t('common.retry')}
        </Button>
      )}
    </div>
  );
}

type AlertTone = 'danger' | 'warning' | 'success' | 'info';
const alertTones: Record<AlertTone, { box: string; Icon: typeof CircleAlert }> = {
  danger: { box: 'bg-danger-bg text-danger', Icon: CircleAlert },
  warning: { box: 'bg-danger-bg text-danger', Icon: TriangleAlert },
  success: { box: 'bg-success-bg text-success', Icon: CircleCheck },
  info: { box: 'bg-surface-2 text-primary', Icon: Info },
};

/** Inline message. Errors interrupt (role=alert); the other tones are polite (role=status). */
export function Alert({ children, tone = 'danger', className }: { children: ReactNode; tone?: AlertTone; className?: string }) {
  const { box, Icon } = alertTones[tone];
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={cx('flex items-start gap-2.5 rounded-[14px] px-4 py-3 text-sm font-medium', box, className)}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/**
 * Dialog (§8): centred, max 480px, radius 28, padding 28, Fraunces 26px title; a bottom sheet on phones.
 * Native <dialog>, so focus trapping, Escape and the backdrop come from the browser.
 */
export function Modal({
  open,
  onClose,
  title,
  children,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { t } = useI18n();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      // React passes these events on from a dialog opened inside this one (the "add icon" form inside the
      // exercise form): only this dialog's own close or Escape closes it.
      onClose={(e) => {
        if (e.target === ref.current) onClose();
      }}
      onCancel={(e) => {
        if (e.target !== ref.current) return;
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className={cx(
        'm-auto w-[calc(100%-2rem)] rounded-[28px] border border-border bg-surface p-0 text-ink shadow-pop',
        // Phones: a bottom sheet, full width, rounded on top only.
        'max-sm:mb-0 max-sm:w-full max-sm:max-w-none max-sm:rounded-b-none max-sm:border-b-0',
        wide ? 'sm:max-w-xl' : 'sm:max-w-[480px]',
      )}
    >
      {open && (
        <div className="max-h-[88dvh] overflow-y-auto p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:p-7">
          <div className="mb-6 flex items-start justify-between gap-4">
            <h2 className="font-display pt-1 text-[1.625rem] leading-tight">{title}</h2>
            <IconButton label={t('common.close')} size="sm" onClick={onClose} className="-m-1">
              <X className="size-5" aria-hidden />
            </IconButton>
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}

/** Dialog footer: actions at the bottom end (outline Cancel + primary Save); stacked on phones. */
export function ModalActions({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('mt-7 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}>{children}</div>;
}

/** Confirm dialog (§8): modal template, destructive action on --danger. */
export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  onConfirm,
  onClose,
  loading,
}: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
  loading?: boolean;
}) {
  const { t } = useI18n();
  return (
    <Modal open={open} onClose={onClose} title={title}>
      <div className="text-[15px] text-ink-2">{body}</div>
      <ModalActions>
        <Button variant="outline" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button variant="danger" loading={loading} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </ModalActions>
    </Modal>
  );
}

export function Pagination({ page, totalPages, onChange }: { page: number; totalPages: number; onChange: (p: number) => void }) {
  const { t } = useI18n();
  if (totalPages <= 1) return null;
  return (
    <nav className="flex items-center justify-between gap-3 border-t border-border px-5 py-4 text-sm" aria-label="Pagination">
      <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onChange(page - 1)}>
        {t('common.previous')}
      </Button>
      <span className="text-muted">
        <span className="num">{t('common.pageOf', { page, total: totalPages })}</span>
      </span>
      <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => onChange(page + 1)}>
        {t('common.next')}
      </Button>
    </nav>
  );
}

/**
 * One-of-N choice as a row of pills (§6): the selected one is ink, the others transparent with a 1.5px border.
 * A radiogroup: arrow keys move between options, only the selected one is in the tab order.
 */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
  className?: string;
}) {
  const move = (dir: number) => {
    const i = options.findIndex((o) => o.value === value);
    const next = options[(i + dir + options.length) % options.length];
    onChange(next.value);
  };
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cx('inline-flex max-w-full flex-wrap gap-1.5', className)}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        const group = e.currentTarget;
        const rtl = getComputedStyle(group).direction === 'rtl';
        e.preventDefault();
        move((e.key === 'ArrowRight') !== rtl ? 1 : -1);
        requestAnimationFrame(() => group.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
      }}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(o.value)}
            className={cx(
              'h-10 shrink-0 rounded-full border-[1.5px] px-4 text-sm font-semibold whitespace-nowrap transition-[background-color,border-color,color,scale] duration-(--dur-ui) active:scale-[0.97]',
              on ? 'border-ink bg-ink text-on-ink' : 'border-border text-ink-2 hover:border-border-strong hover:text-ink',
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** True while the viewport is narrower than the shell breakpoint (900px). */
export function useNarrow(query = '(max-width: 899px)') {
  const [narrow, setNarrow] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return narrow;
}

/** A range picker: segmented pills on wide screens, a dropdown under 900px so it never overflows. */
export function RangePicker<T extends string>(props: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  const narrow = useNarrow();
  if (!narrow) return <SegmentedControl {...props} />;
  return (
    <Select aria-label={props.label} value={props.value} onChange={(e) => props.onChange(e.target.value as T)} className="min-w-40">
      {props.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </Select>
  );
}

/** Table classes shared by every data table (§8): 12px uppercase muted header, 1px row separators. */
export const th = 'px-5 py-3.5 text-xs font-bold tracking-[0.08em] uppercase whitespace-nowrap text-muted';
export const td = 'px-5 py-3.5 align-middle text-[15px]';
export const tableHead = 'border-b border-border';
export const tableRow = 'border-b border-border last:border-0 transition-colors duration-(--dur-hover) hover:bg-surface-2/40';

/**
 * Stat band (§6): no card backgrounds — a grid with a 1px --text top rule, a 1px --border bottom rule and
 * hairline column dividers. Children are StatTile cells.
 */
export function StatGrid({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('grid border-t border-b border-t-ink border-b-border', className)}>{children}</div>;
}

/** One figure in the stat band: 13px label, Fraunces value, optional hint. */
export function StatTile({
  label,
  value,
  hint,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  tone?: 'accent' | 'success' | 'warning' | 'neutral';
}) {
  return (
    <div className="stat-cell min-w-0 px-0 py-5 sm:px-6 sm:py-6">
      <div className="truncate text-[13px] font-medium text-ink-2">{label}</div>
      <div className="big-num mt-3 text-[2.75rem] text-ink sm:text-[3.75rem]">
        <Ticker value={value} className="num" />
      </div>
      {hint && <div className="mt-2.5 text-[13px] text-muted">{hint}</div>}
    </div>
  );
}
