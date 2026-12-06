import type { ReactNode } from 'react';
import { Brand, Preferences } from '../components/AppShell';
import { WaveArt } from '../components/Logo';
import { WaveTitle, useDocumentTitle } from '../components/ui';
import { useI18n } from '../i18n/I18nProvider';

/**
 * Sign in / sign up (§8): split screen. The brand panel (45%, --sidebar in both themes) carries the logo, the
 * tagline and faint wave line art; the form sits centred on --bg. Under 900px the panel shrinks to a 160px band.
 */
export function AuthLayout({
  eyebrow,
  title,
  subtitle,
  children,
  footer,
}: {
  eyebrow?: string;
  /** "Sign|in." — the part after "|" is set in italic. */
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const { t } = useI18n();
  useDocumentTitle(eyebrow ?? title);
  return (
    <div className="flex min-h-dvh flex-col bg-bg min-[900px]:flex-row">
      <aside className="relative flex h-40 shrink-0 flex-col justify-between overflow-hidden bg-sidebar px-5 py-5 text-on-sidebar min-[900px]:sticky min-[900px]:top-0 min-[900px]:h-dvh min-[900px]:w-[45%] min-[900px]:p-14">
        <WaveArt
          strokeWidth={1.4}
          className="pointer-events-none absolute -end-[12%] -bottom-[30%] w-[85%] text-on-sidebar opacity-[0.12] min-[900px]:-bottom-[4%] min-[900px]:w-[120%]"
        />
        <div className="relative flex items-center justify-between gap-3">
          <Brand onDark />
          <Preferences onDark className="min-[900px]:hidden" />
        </div>
        <div className="relative">
          <p className="font-display text-[1.75rem] leading-[1.05] tracking-[-0.02em] min-[900px]:text-[3rem]">{t('auth.tagline')}</p>
          <p className="mt-4 hidden max-w-sm text-[15px] text-on-sidebar-2 min-[900px]:block">{t('app.tagline')}</p>
        </div>
        <p className="relative hidden text-xs text-on-sidebar-2 min-[900px]:block">
          © 2026 Workout Tracker · {t('auth.credit')}{' '}
          <a href="https://github.com/cyb3rfix" target="_blank" rel="noopener noreferrer" className="underline-offset-2 hover:text-on-sidebar hover:underline">
            Cyb3rFix
          </a>
        </p>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="hidden justify-end px-14 pt-10 min-[900px]:flex">
          <Preferences />
        </header>
        <main className="flex flex-1 items-center justify-center px-5 py-10 min-[900px]:px-14">
          <div className="w-full max-w-[400px] animate-rise">
            {eyebrow && <p className="eyebrow mb-3">{eyebrow}</p>}
            <h1 className="font-display text-[2.75rem] leading-[1.02] tracking-[-0.02em] text-ink min-[900px]:text-[3.5rem]">
              <WaveTitle text={title} />
            </h1>
            {subtitle && <p className="mt-3 text-[15px] text-ink-2">{subtitle}</p>}
            <div className="mt-8">{children}</div>
            {footer && <div className="mt-8 space-y-2 text-sm text-ink-2">{footer}</div>}
          </div>
        </main>
      </div>
    </div>
  );
}
