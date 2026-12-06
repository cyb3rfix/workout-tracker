import { useQuery } from '@tanstack/react-query';
import { ChartNoAxesColumn, Dumbbell, LayoutDashboard, LogOut, Menu, Moon, Settings, Sun, UserRound, Users, X } from 'lucide-react';
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useI18n } from '../i18n/I18nProvider';
import type { MessageKey } from '../i18n/messages';
import { homeFor, useAuth } from '../lib/auth';
import { useTheme } from '../lib/theme';
import { repo } from '../offline/repo';
import { useSync } from '../offline/SyncProvider';
import { SyncIndicator, SyncNotices } from './SyncStatus';
import { Logo } from './Logo';
import { ConfirmDialog, cx, IconButton } from './ui';

type Icon = ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;

/** "Today": the small wave / zig-zag from the logo, drawn like the other 18px nav icons (stroke 2, rounded). */
function WaveIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 8l4 8 5-6.5 5 6.5 4-8" />
    </svg>
  );
}

interface NavItem {
  to: string;
  label: MessageKey;
  icon: Icon;
}

const userNav: NavItem[] = [
  { to: '/dashboard', label: 'nav.dashboard', icon: WaveIcon },
  { to: '/profile', label: 'nav.profile', icon: ChartNoAxesColumn },
  { to: '/settings', label: 'nav.settings', icon: Settings },
];

const adminNav: NavItem[] = [
  { to: '/admin/dashboard', label: 'nav.adminDashboard', icon: LayoutDashboard },
  { to: '/admin/exercises', label: 'nav.exercises', icon: Dumbbell },
  { to: '/admin/users', label: 'nav.users', icon: Users },
  { to: '/admin/profile', label: 'nav.adminProfile', icon: UserRound },
];

/**
 * The logo and name as a link home, the same on every page. Signed in, home is that account's dashboard, from the
 * same session state the route guards use (admins never land on the user dashboard). Signed out, it is the sign-in
 * page of the portal being shown, never a protected page.
 */
export function BrandLink({ children, className }: { children: ReactNode; className?: string }) {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const { t } = useI18n();
  const to = user ? homeFor(user) : pathname.startsWith('/admin') ? '/admin/login' : '/login';
  return (
    <Link
      to={to}
      aria-label={t('nav.home')}
      className={cx('inline-flex shrink-0 rounded-[14px] transition-[opacity,scale] hover:opacity-90 active:scale-[0.98]', className)}
    >
      {children}
    </Link>
  );
}

export function Brand({ onDark, stacked }: { onDark?: boolean; stacked?: boolean }) {
  return (
    <BrandLink>
      <Logo onDark={onDark} stacked={stacked} />
    </BrandLink>
  );
}

/** Language + theme buttons. `onDark` draws them for the sidebar (always dark); otherwise for page surfaces. */
export function Preferences({ onDark, className }: { onDark?: boolean; className?: string }) {
  const { t, lang, setLang } = useI18n();
  const { theme, toggle } = useTheme();
  const box = onDark
    ? 'border-sidebar-active text-on-sidebar hover:bg-sidebar-active'
    : 'border-border-strong text-ink hover:bg-surface-2';
  return (
    <div className={cx('flex items-center gap-2', className)}>
      <button
        onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}
        className={cx('h-11 flex-1 rounded-[14px] border-[1.5px] px-4 text-sm font-semibold transition-colors', box)}
        lang={lang === 'ar' ? 'en' : 'ar'}
      >
        {t('nav.language')}
      </button>
      <button
        onClick={toggle}
        aria-label={t('nav.theme')}
        title={t('nav.theme')}
        className={cx('flex size-11 shrink-0 items-center justify-center rounded-[14px] border-[1.5px] transition-colors', box)}
      >
        {theme === 'dark' ? <Sun className="size-[18px]" aria-hidden /> : <Moon className="size-[18px]" aria-hidden />}
      </button>
    </div>
  );
}

/** Sidebar streak card (§7.1): the current run of active days, on --accent (an achievement). Users only. */
function StreakCard() {
  const { t } = useI18n();
  const q = useQuery({ queryKey: ['stats', 'summary'], queryFn: repo.summary });
  if (!q.data) return <div className="wt-skeleton h-[136px] rounded-[20px] bg-sidebar-active" aria-hidden />;
  const n = q.data.currentStreak;
  const hint =
    q.data.todayReps > 0
      ? t('shell.streakNext', { n: n + 1 })
      : n > 0
        ? t('shell.streakKeep', { n: n + 1 })
        : t('shell.streakStart');
  return (
    <div className="rounded-[20px] bg-accent p-5 text-on-accent">
      <p className="text-xs font-bold tracking-[0.1em] uppercase">{t('shell.streak')}</p>
      <p className="mt-1.5 flex items-baseline gap-2">
        <span className="big-num num text-[2.75rem]">{n}</span>
        <span className="font-display text-[1.375rem]">
          <em className="text-on-accent!">{t(n === 1 ? 'shell.dayOne' : 'shell.dayMany')}</em>
        </span>
      </p>
      <p className="mt-1 text-[13px] leading-snug">{hint}</p>
    </div>
  );
}

/** Everything in the sidebar; rendered in the desktop column and in the phone drawer. */
function SidebarContent({ onNavigate, onLogout, drawer }: { onNavigate?: () => void; onLogout: () => void; drawer?: boolean }) {
  const { user } = useAuth();
  const { t } = useI18n();
  const nav = user?.role === 'ADMIN' ? adminNav : userNav;
  return (
    <div className="flex min-h-full flex-col gap-8 px-[22px] pt-8 pb-6">
      {!drawer && (
        <div className="px-1">
          <Brand onDark stacked />
        </div>
      )}
      <nav aria-label="Main">
        <ul className="space-y-1.5">
          {nav.map((item) => (
            <li key={item.to}>
              <NavLink
                to={item.to}
                onClick={onNavigate}
                className={({ isActive }) =>
                  cx(
                    'flex h-12 items-center gap-3 rounded-[14px] px-4 text-[15px] font-semibold transition-colors duration-(--dur-hover)',
                    isActive ? 'bg-sidebar-active text-on-sidebar' : 'text-on-sidebar-2 hover:bg-sidebar-active/60 hover:text-on-sidebar',
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    <item.icon className={cx('size-[18px] shrink-0', isActive ? 'text-sidebar-icon' : 'text-on-sidebar-2')} aria-hidden />
                    {t(item.label)}
                  </>
                )}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      {user?.role === 'USER' && <StreakCard />}
      <div className="mt-auto space-y-5">
        <Preferences onDark />
        <div className="flex items-center gap-3 border-t border-sidebar-active pt-5">
          <span
            className="flex size-10 shrink-0 items-center justify-center rounded-full bg-sidebar-icon text-[15px] font-bold text-sidebar uppercase"
            aria-hidden
          >
            {user?.username.slice(0, 1)}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[15px] font-semibold text-on-sidebar" dir="auto" title={user?.username}>
              {user?.username}
            </p>
            {user?.role === 'USER' && <SyncIndicator variant="sidebar" />}
          </div>
          <button
            onClick={onLogout}
            aria-label={t('nav.logout')}
            title={t('nav.logout')}
            className="flex size-10 shrink-0 items-center justify-center rounded-full text-on-sidebar-2 transition-colors hover:bg-sidebar-active hover:text-on-sidebar"
          >
            <LogOut className="size-[18px] rtl:-scale-x-100" aria-hidden />
          </button>
        </div>
      </div>
    </div>
  );
}

/** Phone drawer: a full-height native dialog (focus trap, Escape) holding the sidebar content. */
function Drawer({ open, onClose, onLogout }: { open: boolean; onClose: () => void; onLogout: () => void }) {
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
      aria-label={t('nav.menu')}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className="m-0 h-dvh max-h-none w-[min(320px,86vw)] max-w-none overflow-y-auto bg-sidebar p-0 text-on-sidebar [inset-inline-start:0] [inset-inline-end:auto]"
    >
      {open && (
        <>
          <div className="flex h-16 items-center justify-between px-5">
            <Brand onDark />
            <button
              onClick={onClose}
              aria-label={t('nav.closeMenu')}
              className="flex size-10 items-center justify-center rounded-full text-on-sidebar-2 hover:bg-sidebar-active hover:text-on-sidebar"
            >
              <X className="size-5" aria-hidden />
            </button>
          </div>
          <SidebarContent drawer onNavigate={onClose} onLogout={onLogout} />
        </>
      )}
    </dialog>
  );
}

/** `children` replaces the routed page (used by the 404, which has no route of its own). */
export function AppShell({ children }: { children?: ReactNode }) {
  const { user, logout } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const { state } = useSync();
  const { pathname } = useLocation();
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [menu, setMenu] = useState(false);
  // Changes still on this device only: sign-out keeps them, but the user should know.
  const unsynced = state ? state.pending + state.issues : 0;

  useEffect(() => setMenu(false), [pathname]);

  const doLogout = async () => {
    setConfirmLogout(false);
    await logout();
    navigate(user?.role === 'ADMIN' ? '/admin/login' : '/login', { replace: true });
  };
  const onLogout = () => {
    setMenu(false);
    if (unsynced > 0) setConfirmLogout(true);
    else void doLogout();
  };

  return (
    <div className="min-h-dvh bg-bg min-[900px]:grid min-[900px]:grid-cols-[248px_minmax(0,1fr)]">
      {/* Desktop sidebar (RTL: the grid puts it on the right). */}
      <aside className="hidden bg-sidebar min-[900px]:block">
        <div className="sticky top-0 h-dvh overflow-y-auto">
          <SidebarContent onLogout={onLogout} />
        </div>
      </aside>

      {/* Phone / tablet: 64px top bar with the logo and the menu button. */}
      <header className="sticky top-0 z-30 flex h-16 items-center justify-between bg-sidebar px-5 min-[900px]:hidden">
        <Brand onDark />
        <div className="flex min-w-0 items-center gap-2">
          {/* Offline-first: the sync state stays visible on phones without opening the drawer. */}
          {user?.role === 'USER' && (
            <div className="max-w-[9.5rem] min-w-0">
              <SyncIndicator variant="sidebar" mirror />
            </div>
          )}
          <IconButton label={t('nav.menu')} onClick={() => setMenu(true)} className="text-on-sidebar hover:bg-sidebar-active hover:text-on-sidebar">
            <Menu className="size-[22px]" aria-hidden />
          </IconButton>
        </div>
      </header>
      <Drawer open={menu} onClose={() => setMenu(false)} onLogout={onLogout} />

      <main className="min-w-0 px-5 pt-7 pb-12 min-[900px]:px-14 min-[900px]:pt-12 min-[900px]:pb-16">
        <div className="mx-auto max-w-[1240px]">
          {user?.role === 'USER' && <SyncNotices />}
          {/* Keyed by route so each page fades in on navigation (CSS only; content renders immediately). */}
          <div key={pathname} className="wt-page">
            {children ?? <Outlet />}
          </div>
        </div>
      </main>

      <ConfirmDialog
        open={confirmLogout}
        onClose={() => setConfirmLogout(false)}
        title={t('sync.logoutTitle')}
        body={t('sync.logoutBody', { n: unsynced })}
        confirmLabel={t('sync.logoutAnyway')}
        onConfirm={() => void doLogout()}
      />
    </div>
  );
}
