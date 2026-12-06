import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ME_KEY, onLogout, useAuth } from '../lib/auth';
import { clearIdentity } from './identity';
import { expectLocal, localUnavailable, setActive } from './repo';
import { clearTimer } from '../lib/timer';
import { deleteUserData, LocalStore } from './store';
import { SyncEngine, type AuthProblem, type SyncState } from './sync';
import type { LocalLog, LocalSession, Operation } from './types';

interface SyncContext {
  /** null while there is no USER session, or this browser cannot store data (offline use disabled). */
  state: SyncState | null;
  storageProblem: string | null;
  issues: Operation[];
  exerciseName: (id: string) => string;
  /** The entry as this device shows it (null when deleted here). */
  localEntry: (id: string) => LocalLog | null;
  /** A timed session as this device shows it (null when deleted here). */
  localSession: (id: string) => LocalSession | null;
  retry: () => void;
  keepServer: (operationId: string) => Promise<void>;
  keepMine: (operationId: string) => Promise<void>;
  dismiss: (operationId: string) => Promise<void>;
  /** Sends everything queued and waits for it; false if something is still unsent afterwards. */
  flush: () => Promise<boolean>;
  /** Called after this device reset the statistics. */
  afterReset: (generation: number) => Promise<void>;
}

const Ctx = createContext<SyncContext | null>(null);

/** Query keys answered from the device (see repo.ts); refreshed whenever local data changes. */
const LOCAL_KEYS = new Set(['dashboard', 'stats', 'logs', 'sessions']);

export function SyncProvider({ children }: { children: ReactNode }) {
  const { user, setUser } = useAuth();
  const qc = useQueryClient();
  const [handle, setHandle] = useState<{ store: LocalStore; engine: SyncEngine } | null>(null);
  const [state, setState] = useState<SyncState | null>(null);
  const [issues, setIssues] = useState<Operation[]>([]);
  const [storageProblem, setStorageProblem] = useState<string | null>(null);
  const userId = user?.role === 'USER' ? user.id : null;
  // Before any page asks for data (children render and fetch before this provider's effects run).
  expectLocal(userId);

  // Open this account's database and start syncing; close it when the account changes or signs out.
  useEffect(() => {
    if (!userId || !user) return;
    let cancelled = false;
    let cleanup: (() => void) | null = null;
    let refresh: ReturnType<typeof setTimeout> | null = null;
    const invalidate = () => {
      if (refresh) return;
      refresh = setTimeout(() => {
        refresh = null;
        void qc.invalidateQueries({ predicate: (q) => LOCAL_KEYS.has(String(q.queryKey[0])) });
      }, 0);
    };

    LocalStore.open(user)
      .then((store) => {
        if (cancelled) return store.close();
        const onAuthProblem = (problem: AuthProblem) => {
          if (problem === 'ACCOUNT_DELETED') {
            // The account is gone for good: nothing here can ever sync, and it must not come back.
            setActive(null);
            engine.stop();
            store.close();
            // Its unfinished timer too: there is no account left to save it to.
            clearTimer(store.userId);
            void deleteUserData(store.userId).then(clearIdentity).then(() => setUser(null));
            return;
          }
          // Expired or revoked session: keep everything, ask for a new sign-in, then carry on. The server has
          // just refused the session, so sign out here directly (an expired cookie may already be gone, and
          // the server could then no longer say why) and keep the reason for the sign-in page.
          // A sign-in check already on its way could otherwise land after this and drop the reason.
          void qc.cancelQueries({ queryKey: ME_KEY }).then(() => {
            setActive(null);
            qc.removeQueries({ predicate: (q) => q.queryKey[0] !== ME_KEY[0] });
            qc.setQueryData(ME_KEY, { user: null, offline: false, ended: problem === 'WRONG_ROLE' ? null : problem });
            return clearIdentity();
          });
        };
        const engine = new SyncEngine(store, { onDataChanged: invalidate, onAuthProblem });
        const unsubStore = store.subscribe(() => {
          setIssues(store.issues());
          invalidate();
        });
        const unsubEngine = engine.subscribe(setState);
        setActive({ store, engine });
        setHandle({ store, engine });
        setIssues(store.issues());
        setState(engine.state);
        setStorageProblem(null);
        void navigator.storage?.persist?.().catch(() => undefined);
        engine.start();
        invalidate();
        cleanup = () => {
          setActive(null);
          unsubStore();
          unsubEngine();
          engine.stop();
          store.close();
        };
      })
      .catch((err: unknown) => {
        // No IndexedDB (some private modes): the app keeps working online only.
        console.warn('Offline storage unavailable', err);
        localUnavailable();
        if (!cancelled) setStorageProblem(err instanceof Error && 'code' in err ? String((err as { code: unknown }).code) : 'STORAGE_UNAVAILABLE');
      });

    return () => {
      cancelled = true;
      if (refresh) clearTimeout(refresh);
      cleanup?.();
      setHandle(null);
      setState(null);
      setIssues([]);
    };
    // Re-open only when the account changes; profile edits are handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, qc, setUser]);

  // A profile change made online (e.g. timezone) must reach the local copy before the next pull.
  useEffect(() => {
    if (!handle || !user || user.id !== handle.store.userId) return;
    const cur = handle.store.user;
    if (cur.timezone !== user.timezone || cur.username !== user.username || cur.email !== user.email) void handle.store.adoptUser(user);
  }, [user, handle]);

  // Explicit sign-out: drop this account's copy unless it still holds changes the server has not seen.
  useEffect(
    () =>
      onLogout(async (u) => {
        if (!handle || handle.store.userId !== u.id) return;
        const keep = handle.store.ops.length > 0;
        setActive(null);
        handle.engine.stop();
        handle.store.close();
        if (!keep) await deleteUserData(u.id);
      }),
    [handle],
  );

  const flush = useCallback(async () => {
    if (!handle) return true;
    await handle.engine.syncNow();
    return handle.store.pendingCount() === 0;
  }, [handle]);

  const value = useMemo<SyncContext>(
    () => ({
      state,
      storageProblem,
      issues,
      exerciseName: (id) => handle?.store.exercises.get(id)?.name ?? '—',
      localEntry: (id) => handle?.store.view().get(id) ?? null,
      localSession: (id) => handle?.store.sessionView().get(id) ?? null,
      retry: () => handle?.engine.retryNow(),
      keepServer: async (id) => {
        await handle?.store.keepServer(id);
        handle?.engine.localChange();
      },
      keepMine: async (id) => {
        await handle?.store.keepMine(id);
        handle?.engine.localChange();
      },
      dismiss: async (id) => {
        await handle?.store.dismiss(id);
        handle?.engine.localChange();
      },
      flush,
      afterReset: async (generation) => {
        if (!handle) return;
        await handle.store.applyReset(generation);
        handle.engine.localChange();
      },
    }),
    [state, storageProblem, issues, handle, flush],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSync() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useSync must be used inside SyncProvider');
  return ctx;
}
