import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError } from '../api/client';
import { messages, type Lang, type MessageKey } from './messages';

type Vars = Record<string, string | number>;

interface I18n {
  lang: Lang;
  dir: 'ltr' | 'rtl';
  setLang: (lang: Lang) => void;
  t: (key: MessageKey, vars?: Vars) => string;
  /** Formats a calendar day (YYYY-MM-DD) without timezone shifts. */
  formatDay: (day: string, style?: 'short' | 'long') => string;
  formatDateTime: (iso: string) => string;
  formatTime: (iso: string) => string;
  formatNumber: (n: number, maxFractionDigits?: number) => string;
  /** Turns any thrown error into a user-facing, translated message. */
  errorMessage: (err: unknown) => string;
}

const I18nContext = createContext<I18n | null>(null);

function initialLang(): Lang {
  try {
    const saved = localStorage.getItem('wt.lang');
    if (saved === 'ar' || saved === 'en') return saved;
  } catch {
    /* storage unavailable */
  }
  return navigator.language?.startsWith('ar') ? 'ar' : 'en';
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initialLang);
  const dir = lang === 'ar' ? 'rtl' : 'ltr';

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dir;
  }, [lang, dir]);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    try {
      localStorage.setItem('wt.lang', l);
    } catch {
      /* storage unavailable */
    }
  }, []);

  const value = useMemo<I18n>(() => {
    // Western digits in both languages keep numbers consistent with inputs and charts.
    const locale = lang === 'ar' ? 'ar-u-nu-latn' : 'en-US';
    const t = (key: MessageKey, vars?: Vars) => {
      let s: string = messages[lang][key] ?? messages.en[key] ?? key;
      if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
      return s;
    };
    const numberFmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
    return {
      lang,
      dir,
      setLang,
      t,
      formatDay: (day, style = 'short') =>
        new Intl.DateTimeFormat(locale, {
          timeZone: 'UTC',
          ...(style === 'long'
            ? { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }
            : { year: 'numeric', month: 'short', day: 'numeric' }),
        }).format(new Date(`${day}T00:00:00Z`)),
      formatDateTime: (iso) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)),
      formatTime: (iso) => new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(new Date(iso)),
      formatNumber: (n, max = 1) =>
        max === 1 ? numberFmt.format(n) : new Intl.NumberFormat(locale, { maximumFractionDigits: max }).format(n),
      errorMessage: (err) => {
        if (err instanceof ApiError) {
          if (err.code === 'NETWORK_ERROR') return t('common.networkError');
          const key = `error.${err.code}` as MessageKey;
          if (key in messages.en) return t(key);
          // Server validation messages are precise; show them rather than a generic error.
          if (err.status < 500 && err.message) return err.message;
        }
        return t('common.genericError');
      },
    };
  }, [lang, dir, setLang]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside I18nProvider');
  return ctx;
}
