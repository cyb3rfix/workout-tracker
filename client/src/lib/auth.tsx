import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { api, ApiError } from '../api/client';
import type { User } from '../api/types';
import { cachedIdentityId, clearIdentity, isLogoutPending, offlineIdentity, saveIdentity, setLogoutPending } from '../offline/identity';
import { deleteUserData } from '../offline/store';
import { clearTimer } from './timer';

interface Auth {
  user: User | null;
  loading: boolean;
  /** Signed in from the identity cached on this device: the server could not be reached to confirm it. */
  offline: boolean;
  /** Showing the identity cached on this device while the server is being asked (not yet known to be offline). */
  verifying: boolean;
  /** Why the server no longer accepts this browser's session (expired, revoked), if it said so. */
  ended: string | null;
  setUser: (user: User | null) => void;
  logout: () => Promise<void>;
}

interface Me {
  user: User | null;
  offline: boolean;
  ended?: string | null;
}

const AuthContext = createContext<Auth | null>(null);
export const ME_KEY = ['me'];
/** The identity cached on this device, read without the network (a sub-key, so `setUser` keeps it). */
const DEVICE_KEY = ['me', 'device'];
/** How long the server gets to answer "who am I?". Never blocks the app when an identity is cached. */
const ME_TIMEOUT_MS = 8_000;

/** Who this device can open the app as, without the server: nobody after a sign-out made offline. */
async function deviceIdentity(): Promise<User | null> {
  if (await isLogoutPending()) return null;
  return offlineIdentity();
}

/** Anything cached for another account must never be shown to this one. */
const dropOtherQueries = (qc: QueryClient) => qc.removeQueries({ predicate: (q) => q.queryKey[0] !== ME_KEY[0] });

type LogoutHandler = (user: User) => Promise<void>;
const logoutHandlers = new Set<LogoutHandler>();
/** Lets the offline layer clean up this account's data on an explicit sign-out (not on an expired session). */
export function onLogout(fn: LogoutHandler) {
  logoutHandlers.add(fn);
  return () => void logoutHandlers.delete(fn);
}

async function fetchMe(qc: QueryClient): Promise<Me> {
  try {
    // Signed out while offline: end that session on the server before trusting the cookie again.
    if (await isLogoutPending()) {
      await api.post('/auth/logout', undefined, { timeoutMs: ME_TIMEOUT_MS });
      await setLogoutPending(false);
    }
    const r = await api.get<{ user: User | null; reason?: string | null }>('/auth/me', { timeoutMs: ME_TIMEOUT_MS });
    const cachedId = await cachedIdentityId();
    if (r.user) {
      // The app may already be showing the cached identity; if the server says it is someone else, nothing
      // of the previous account stays on screen.
      if (cachedId && cachedId !== r.user.id) dropOtherQueries(qc);
      await saveIdentity(r.user);
      qc.setQueryData(DEVICE_KEY, r.user.role === 'USER' ? r.user : null);
      return { user: r.user, offline: false, ended: null };
    }
    // No reason from the server, yet this device was still signed in (an explicit sign-out clears the cached
    // identity): the browser already dropped the expired cookie. Say so, rather than show a plain sign-in.
    const ended = r.reason ?? (cachedId ? 'SESSION_EXPIRED' : null);
    if (ended === 'ACCOUNT_DELETED' && cachedId) {
      // The account is gone for good (as when the sync engine finds out): its unfinished timer and local copy
      // go too. Not awaited: the local store may still be open and closes once the user is signed out.
      clearTimer(cachedId);
      void deleteUserData(cachedId).catch(() => undefined);
    }
    await clearIdentity();
    qc.setQueryData(DEVICE_KEY, null);
    return { user: null, offline: false, ended };
  } catch (err) {
    // An unreachable server, or one that can't answer properly (5xx; Caddy says 502 while the app behind it
    // is stopped), falls back to the device. Only a 4xx is the server's own word about this session.
    if (err instanceof ApiError && (err.code === 'NETWORK_ERROR' || err.status >= 500)) return { user: await deviceIdentity(), offline: true };
    throw err;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  // Two independent sources. The device answers in milliseconds, so the app opens at once with the last
  // confirmed identity and its local data; the server's answer (which may never come: PC off, another
  // network) only confirms it, ends an expired session, or switches account. Nothing waits for it.
  const device = useQuery({ queryKey: DEVICE_KEY, queryFn: deviceIdentity, staleTime: Infinity, gcTime: Infinity, retry: false });
  const server = useQuery({
    queryKey: ME_KEY,
    queryFn: () => fetchMe(qc),
    staleTime: 5 * 60_000,
    // fetchMe already turns "no answer" into the offline result; anything else is the server's own word.
    retry: false,
  });
  const data = server.data;
  const verifying = server.isPending && !!device.data;
  const isPending = server.isPending && (device.isPending || !device.data);

  // Opened offline: confirm the session as soon as the server is reachable again.
  const offline = data?.offline ?? false;
  useEffect(() => {
    if (!offline) return;
    const recheck = () => void qc.invalidateQueries({ queryKey: ME_KEY, exact: true });
    const onVisible = () => document.visibilityState === 'visible' && recheck();
    window.addEventListener('online', recheck);
    document.addEventListener('visibilitychange', onVisible);
    const timer = setInterval(recheck, 60_000);
    return () => {
      window.removeEventListener('online', recheck);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(timer);
    };
  }, [offline, qc]);

  const setUser = useCallback(
    (user: User | null) => {
      // A different identity must never see the previous one's cached data.
      dropOtherQueries(qc);
      qc.setQueryData<Me>(ME_KEY, { user, offline: false });
      qc.setQueryData(DEVICE_KEY, user?.role === 'USER' ? user : null);
      if (user) {
        void setLogoutPending(false);
        void saveIdentity(user);
      } else void clearIdentity();
    },
    [qc],
  );

  const user = data ? data.user : verifying ? device.data! : null;
  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'NETWORK_ERROR') await setLogoutPending(true);
    }
    await clearIdentity();
    if (user) for (const fn of logoutHandlers) await fn(user).catch((e) => console.warn('Logout cleanup failed', e));
    setUser(null);
  }, [setUser, user]);

  const ended = data?.ended ?? null;
  const value = useMemo(
    () => ({ user, loading: isPending, offline, verifying, ended, setUser, logout }),
    [user, isPending, offline, verifying, ended, setUser, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

export const homeFor = (user: User) => (user.role === 'ADMIN' ? '/admin/dashboard' : '/dashboard');
