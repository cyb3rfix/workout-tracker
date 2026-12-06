import { useI18n } from '../i18n/I18nProvider';
import { cx } from './ui';

/*
 * "The Wave" mark (docs/reference/design-brief.md §4): a continuous zig-zag drawing a W — one movement up and down, repeated —
 * ending in a golden dot, the last rep. 56×56 grid. The mark keeps its fixed colours in both themes
 * (--logo-* tokens). At 24px or smaller the dot is dropped and the stroke thickens, as in public/favicon.svg.
 */
export function LogoMark({ className, small }: { className?: string; small?: boolean }) {
  return (
    <svg viewBox="0 0 56 56" className={cx('shrink-0', className)} aria-hidden focusable="false">
      <rect width="56" height="56" rx="18" fill="var(--logo-tile)" />
      <path
        d="M12.5 20 L19.5 36 L28 24.5 L36.5 36 L43.5 20"
        fill="none"
        stroke="var(--logo-wave)"
        strokeWidth={small ? 6 : 4.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {!small && <circle cx="43.5" cy="20" r="3.8" fill="var(--logo-dot)" />}
    </svg>
  );
}

/** The bare wave line (no tile): decoration for empty states and the sign-in panel. */
export function WaveArt({ className, strokeWidth = 4.6 }: { className?: string; strokeWidth?: number }) {
  return (
    <svg viewBox="8 14 40 28" className={cx('shrink-0', className)} aria-hidden focusable="false">
      <path
        d="M12.5 20 L19.5 36 L28 24.5 L36.5 36 L43.5 20"
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Horizontal lockup: mark + wordmark. "Workout" in Fraunces 400 and an italic light "Tracker" — lavender on the
 * dark sidebar/brand panel, --primary on light surfaces. Arabic: «متتبّع التمارين» in Readex Pro 500.
 */
export function Logo({
  onDark,
  compact,
  stacked,
  size = 'md',
  className,
}: {
  onDark?: boolean;
  compact?: boolean;
  /** Two-line English wordmark ("Workout" over "Tracker"), as in the sidebar. */
  stacked?: boolean;
  size?: 'md' | 'lg';
  className?: string;
}) {
  const { lang } = useI18n();
  return (
    <span className={cx('inline-flex items-center gap-3', className)}>
      <LogoMark className={size === 'lg' ? 'size-14' : 'size-10'} />
      <span className={cx('leading-none whitespace-nowrap', compact && 'max-[899px]:sr-only', size === 'lg' ? 'text-[2rem]' : 'text-[1.375rem]')}>
        {lang === 'ar' ? (
          <span className={cx('font-medium [font-family:var(--font-ar)]', onDark ? 'text-on-sidebar' : 'text-ink')}>متتبّع التمارين</span>
        ) : (
          <span className={cx('[font-family:var(--font-display)] tracking-[-0.02em]', stacked && 'flex flex-col gap-1')}>
            <span className={onDark ? 'text-on-sidebar' : 'text-ink'}>Workout</span>{stacked ? null : ' '}
            <span className={cx('font-light italic', onDark ? 'text-sidebar-icon' : 'text-primary')}>Tracker</span>
          </span>
        )}
      </span>
    </span>
  );
}
