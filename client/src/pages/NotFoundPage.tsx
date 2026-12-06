import { Link } from 'react-router-dom';
import { AppShell, Brand, Preferences } from '../components/AppShell';
import { WaveArt } from '../components/Logo';
import { WaveTitle, cx, pressable, useDocumentTitle } from '../components/ui';
import { useI18n } from '../i18n/I18nProvider';
import { homeFor, useAuth } from '../lib/auth';

/** 404 (§8): inside the shell when signed in, otherwise on plain --bg. "Lost the set." and one way back. */
export function NotFoundPage() {
  const { user } = useAuth();
  if (user)
    return (
      <AppShell>
        <Lost />
      </AppShell>
    );
  return (
    <div className="flex min-h-dvh flex-col bg-bg">
      <header className="flex items-center justify-between gap-3 px-5 py-5 min-[900px]:px-14 min-[900px]:py-10">
        <Brand />
        <Preferences />
      </header>
      <main className="flex flex-1 items-center justify-center px-5 pb-16">
        <Lost />
      </main>
    </div>
  );
}

function Lost() {
  const { t } = useI18n();
  const { user } = useAuth();
  const isUser = user?.role === 'USER';
  useDocumentTitle(t('notFound.title'));
  return (
    <section className="flex flex-col items-center py-16 text-center">
      <WaveArt strokeWidth={3} className="w-12 text-scale-3" />
      <h1 className="mt-6 font-display text-[4rem] leading-none tracking-[-0.03em] text-ink sm:text-[6rem]">
        <WaveTitle text={t('notFound.title')} />
      </h1>
      <p className="mt-5 max-w-md text-[15px] text-ink-2">{t('notFound.body')}</p>
      <Link
        to={user ? homeFor(user) : '/'}
        className={cx(
          'mt-8 inline-flex h-[46px] items-center justify-center rounded-full bg-primary px-6 text-[15px] font-semibold text-on-primary hover:bg-primary-hover',
          pressable,
        )}
      >
        {t(isUser ? 'notFound.today' : 'notFound.home')}
      </Link>
    </section>
  );
}
