import { CircleAlert, CircleCheck, X } from 'lucide-react';
import { useI18n } from '../i18n/I18nProvider';
import { cx } from './ui';
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';

type Kind = 'success' | 'error';
interface ToastItem {
  id: number;
  kind: Kind;
  message: string;
  leaving?: boolean;
}

const ToastContext = createContext<((kind: Kind, message: string) => void) | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  // Fade out briefly, then unmount (the exit is shorter than the entrance so it never lingers).
  const dismiss = useCallback((id: number) => {
    setItems((all) => all.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    setTimeout(() => setItems((all) => all.filter((t) => t.id !== id)), 160);
  }, []);
  const push = useCallback(
    (kind: Kind, message: string) => {
      const id = nextId.current++;
      setItems((all) => [...all.slice(-2), { id, kind, message }]);
      setTimeout(() => dismiss(id), kind === 'error' ? 6000 : 3500);
    },
    [dismiss],
  );

  return (
    <ToastContext.Provider value={push}>
      {children}
      <Toasts items={items} dismiss={dismiss} />
    </ToastContext.Provider>
  );
}

/** Toasts (§8): --ink pills, 14px; bottom-centre on phones, bottom-right (inline-end) from 900px. */
function Toasts({ items, dismiss }: { items: ToastItem[]; dismiss: (id: number) => void }) {
  const { t: tr } = useI18n();
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-[calc(1.25rem+env(safe-area-inset-bottom))] z-[60] flex flex-col items-center gap-2 px-4 min-[900px]:inset-x-auto min-[900px]:end-8 min-[900px]:bottom-8 min-[900px]:items-end min-[900px]:px-0"
    >
      {items.map((t) => (
        <div
          key={t.id}
          role={t.kind === 'error' ? 'alert' : 'status'}
          className={cx(
            'pointer-events-auto flex max-w-[min(26rem,100%)] items-center gap-2.5 rounded-full bg-ink py-2 ps-4 pe-2 text-sm text-on-ink shadow-pop',
            t.leaving ? 'wt-leave' : 'animate-rise',
          )}
        >
          {t.kind === 'success' ? (
            <CircleCheck className="wt-pop-in size-[18px] shrink-0 opacity-80" aria-hidden />
          ) : (
            <CircleAlert className="wt-pop-in size-[18px] shrink-0 opacity-80" aria-hidden />
          )}
          <p className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{t.message}</p>
          <button
            onClick={() => dismiss(t.id)}
            className="flex size-8 shrink-0 items-center justify-center rounded-full opacity-70 transition-[opacity,background-color] hover:bg-on-ink/10 hover:opacity-100"
            aria-label={tr('common.close')}
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
      ))}
    </div>
  );
}

export function useToast() {
  const push = useContext(ToastContext);
  if (!push) throw new Error('useToast must be used inside ToastProvider');
  return useMemo(
    () => ({ success: (m: string) => push('success', m), error: (m: string) => push('error', m) }),
    [push],
  );
}
