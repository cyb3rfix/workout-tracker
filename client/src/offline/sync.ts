import { api, ApiError } from '../api/client';
import type { User } from '../api/types';
import type { LocalStore } from './store';
import type { LocalExercise, Operation, OpResult, ServerLog, ServerSession, Snapshot } from './types';

/*
 * Moves data between this device and the home server. Independent of React: the UI only reads `state`
 * and calls `request()`.
 *
 *  - Runs on: start, sign-in, the browser's "online" event, the tab becoming visible again, after every
 *    local change, every 2 minutes while visible, and when the user presses "Sync now".
 *  - Decides "online" with a real request to /api/health (with a timeout); navigator.onLine only says
 *    whether there is *some* network, not whether the home server is reachable.
 *  - On failure it retries with exponential backoff and random jitter (2 s … 5 min). Nothing is ever
 *    dropped from the queue because of a network problem.
 *  - Only one tab syncs at a time (Web Locks); the others are told about changes over a BroadcastChannel.
 */

export type AuthProblem = 'SESSION_EXPIRED' | 'SESSION_REVOKED' | 'ACCOUNT_DELETED' | 'WRONG_ROLE';

export interface SyncState {
  /** null until the first health check finishes. */
  online: boolean | null;
  syncing: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  pending: number;
  issues: number;
  bootstrapped: boolean;
  authProblem: AuthProblem | null;
  nextRetryAt: number | null;
}

const PUSH_BATCH = 50;
const PULL_LIMIT = 200;
const LOG_PAGE = 500;
const HEALTH_TIMEOUT = 4000;
const REQUEST_TIMEOUT = 20_000;
const PERIODIC = 2 * 60_000;
const BACKOFF_MIN = 2000;
const BACKOFF_MAX = 5 * 60_000;

class Offline extends Error {}

async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await run(ctrl.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** True only when the app's own server answers, not just any network or a captive portal. */
export async function probeServer(): Promise<boolean> {
  try {
    return await withTimeout(HEALTH_TIMEOUT, async (signal) => {
      const res = await fetch('/api/health', { cache: 'no-store', credentials: 'same-origin', signal });
      if (!res.ok) return false;
      const body = await res.json().catch(() => null);
      return body?.app === 'daily-workout-tracker' && body.ok === true;
    });
  } catch {
    return false;
  }
}

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  try {
    // The limit used to be set up here without reaching fetch, so a server that stopped answering mid-sync
    // left the engine "syncing" for good. A push that times out after the server applied it is resent
    // with the same operation ids, and the server answers it from its record instead of applying it twice.
    const opts = { timeoutMs: REQUEST_TIMEOUT };
    return await (method === 'GET' ? api.get<T>(path, opts) : api.post<T>(path, body, opts));
  } catch (err) {
    if (err instanceof ApiError && err.code === 'NETWORK_ERROR') throw new Offline();
    throw err;
  }
}

type Bootstrap = {
  cursor: number;
  generation: number;
  user: User;
  exercises: LocalExercise[];
  snapshots: Snapshot[];
  logCount: number;
  sessions?: ServerSession[];
};
type PullPage =
  | { resync: true; reason: string }
  | {
      resync?: undefined;
      cursor: number;
      hasMore: boolean;
      generation: number;
      user: User;
      logs: ServerLog[];
      deletedLogIds: string[];
      exercises: LocalExercise[];
      deletedExerciseIds: string[];
      snapshots: Snapshot[];
      sessions?: ServerSession[];
      deletedSessionIds?: string[];
    };

const connection = () => (navigator as Navigator & { connection?: EventTarget }).connection;

export class SyncEngine {
  state: SyncState;
  private listeners = new Set<(s: SyncState) => void>();
  private running: Promise<void> | null = null;
  private again = false;
  private failures = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private periodicTimer: ReturnType<typeof setInterval> | null = null;
  private debounce: ReturnType<typeof setTimeout> | null = null;
  private channel: BroadcastChannel | null = null;
  private stopped = false;
  private unsubscribe: () => void;

  constructor(
    private store: LocalStore,
    private hooks: { onDataChanged: () => void; onAuthProblem: (p: AuthProblem) => void },
  ) {
    this.state = {
      online: null,
      syncing: false,
      lastSyncAt: store.meta.lastSyncAt,
      lastError: null,
      pending: store.pendingCount(),
      issues: store.issues().length,
      bootstrapped: store.meta.bootstrapComplete,
      authProblem: null,
      nextRetryAt: null,
    };
    this.unsubscribe = store.subscribe(() =>
      this.set({ pending: store.pendingCount(), issues: store.issues().length, lastSyncAt: store.meta.lastSyncAt, bootstrapped: store.meta.bootstrapComplete }),
    );
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`wt-sync-${store.userId}`);
      this.channel.onmessage = (ev) => {
        if (ev.data === 'changed') void store.reload().then(() => hooks.onDataChanged());
        if (ev.data === 'local-change') this.request();
      };
    }
  }

  start() {
    window.addEventListener('online', this.onOnline);
    window.addEventListener('offline', this.onOffline);
    document.addEventListener('visibilitychange', this.onVisible);
    // Switching Wi-Fi networks (home <-> elsewhere) often fires no "online" event; Chrome on Android
    // reports it here. Not relied on: the periodic check and the next app resume cover other browsers.
    connection()?.addEventListener('change', this.onOnline);
    this.periodicTimer = setInterval(() => document.visibilityState === 'visible' && this.request(), PERIODIC);
    this.request();
  }

  stop() {
    this.stopped = true;
    window.removeEventListener('online', this.onOnline);
    window.removeEventListener('offline', this.onOffline);
    document.removeEventListener('visibilitychange', this.onVisible);
    connection()?.removeEventListener('change', this.onOnline);
    if (this.periodicTimer) clearInterval(this.periodicTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.debounce) clearTimeout(this.debounce);
    this.channel?.close();
    this.unsubscribe();
  }

  subscribe(fn: (s: SyncState) => void) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  private set(patch: Partial<SyncState>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn(this.state);
  }

  private onOnline = () => {
    this.failures = 0;
    this.request();
  };
  private onOffline = () => this.set({ online: false });
  private onVisible = () => document.visibilityState === 'visible' && this.request();

  /** A local change was saved: send it soon (short debounce groups quick successive edits). */
  localChange() {
    this.channel?.postMessage('changed');
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => this.request(), 300);
  }

  /** "Sync now": also skips the current backoff wait. */
  retryNow() {
    this.failures = 0;
    this.request();
  }

  /** Syncs now and resolves when this tab has nothing more to do (used before a reset). */
  async syncNow() {
    this.retryNow();
    while (this.running) await this.running;
  }

  /** Runs a sync unless one is running (then runs once more right after it). */
  request() {
    if (this.stopped || this.state.authProblem) return;
    if (this.running) {
      this.again = true;
      return;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.running = this.exclusive().finally(() => {
      this.running = null;
      if (this.again && !this.stopped) {
        this.again = false;
        this.request();
      }
    });
  }

  /** One tab at a time. Browsers without Web Locks fall back to "this tab only". */
  private exclusive(): Promise<void> {
    const locks = (navigator as Navigator & { locks?: LockManager }).locks;
    if (!locks) return this.cycle();
    return locks.request(`wt-sync-${this.store.userId}`, { ifAvailable: true }, async (lock) => {
      if (!lock) {
        // Another tab is syncing and will broadcast what changed; check back later.
        this.scheduleRetry(BACKOFF_MIN * 2);
        return;
      }
      await this.cycle();
    });
  }

  private async cycle() {
    this.set({ syncing: true });
    try {
      if (!(await probeServer())) throw new Offline();
      this.set({ online: true });
      if (!this.store.meta.bootstrapComplete) await this.bootstrap();
      await this.push();
      await this.pull();
      await this.store.markSynced();
      this.failures = 0;
      this.set({ lastError: null, nextRetryAt: null });
      this.channel?.postMessage('changed');
      this.hooks.onDataChanged();
    } catch (err) {
      await this.handleFailure(err);
    } finally {
      this.set({ syncing: false });
    }
  }

  private async handleFailure(err: unknown) {
    if (err instanceof Offline) {
      this.set({ online: false, lastError: 'OFFLINE' });
      this.scheduleBackoff();
      return;
    }
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      // Never retried automatically: the data stays here until the user signs in again.
      const problem: AuthProblem =
        err.status === 403 ? 'WRONG_ROLE' : err.code === 'ACCOUNT_DELETED' ? 'ACCOUNT_DELETED' : err.code === 'SESSION_REVOKED' ? 'SESSION_REVOKED' : 'SESSION_EXPIRED';
      this.set({ authProblem: problem, lastError: problem, online: true });
      this.hooks.onAuthProblem(problem);
      return;
    }
    // Server busy (429/5xx), storage trouble or anything unexpected: try again later.
    const code = err instanceof ApiError ? err.code : err instanceof Error && 'code' in err ? String((err as { code: unknown }).code) : 'SYNC_FAILED';
    console.error('Sync failed', err);
    this.set({ lastError: code });
    this.hooks.onDataChanged();
    this.scheduleBackoff();
  }

  private scheduleBackoff() {
    this.failures++;
    const base = Math.min(BACKOFF_MAX, BACKOFF_MIN * 2 ** (this.failures - 1));
    // "Full jitter": phones that lost the same Wi-Fi do not all come back at the same instant.
    this.scheduleRetry(base / 2 + Math.random() * (base / 2));
  }

  private scheduleRetry(ms: number) {
    if (this.stopped) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.set({ nextRetryAt: Date.now() + ms });
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.request();
    }, ms);
  }

  private async bootstrap() {
    const boot = await call<Bootstrap>('GET', '/sync/bootstrap');
    const logs: ServerLog[] = [];
    let after: string | null = null;
    do {
      const page: { items: ServerLog[]; next: string | null } = await call('GET', `/sync/logs?limit=${LOG_PAGE}${after ? `&after=${encodeURIComponent(after)}` : ''}`);
      logs.push(...page.items);
      after = page.next;
    } while (after);
    // Written in one transaction: an interrupted download leaves the previous copy (or nothing) in place.
    await this.store.replaceAll({ user: boot.user, cursor: boot.cursor, generation: boot.generation, exercises: boot.exercises, snapshots: boot.snapshots, logs, sessions: boot.sessions ?? [] });
  }

  /** Picks what can be sent now: in order, one operation per entry, nothing behind an unresolved one. */
  private sendable(queue: Operation[]): Operation[] {
    const blocked = new Set<string>();
    const batch: Operation[] = [];
    for (const op of queue) {
      if (blocked.has(op.entityId)) continue;
      blocked.add(op.entityId);
      if (op.status === 'pending' || op.status === 'failed') batch.push(op);
      if (batch.length === PUSH_BATCH) break;
    }
    return batch;
  }

  private async push() {
    for (let round = 0; round < 100; round++) {
      const batch = this.sendable(await this.store.readQueue());
      if (!batch.length) return;
      const sending = batch.map((o) => ({ ...o, status: 'syncing' as const, updatedAt: new Date().toISOString() }));
      await this.store.updateOps(sending);
      let response: { results: OpResult[]; generation: number };
      try {
        response = await call('POST', '/sync/push', { operations: sending.map(wire) });
      } catch (err) {
        // The server may or may not have applied them; they go back to the queue and are resent with
        // the same operation ids, which the server recognises.
        const code = err instanceof Offline ? 'OFFLINE' : err instanceof ApiError ? err.code : 'SYNC_FAILED';
        await this.store.updateOps(sending.map((o) => ({ ...o, status: 'failed' as const, retryCount: o.retryCount + 1, lastError: code })));
        throw err;
      }
      await this.store.applyResults(sending, response.results, response.generation);
      this.hooks.onDataChanged();
      // Everything left needs the user or waits for a retry.
      if (response.results.every((r) => r.status === 'retry')) return;
    }
  }

  private async pull() {
    for (let page = 0; page < 1000; page++) {
      const res = await call<PullPage>('GET', `/sync/pull?cursor=${this.store.meta.cursor}&limit=${PULL_LIMIT}`);
      if (res.resync) {
        await this.bootstrap();
        return;
      }
      await this.store.applyPull(res);
      await this.store.reload();
      if (!res.hasMore) return;
    }
  }
}

/** The operation as sent: no owner (the server takes it from the session), no local bookkeeping. */
function wire(op: Operation) {
  const base = { operationId: op.operationId, type: op.operationType, entityId: op.entityId, generation: op.generation };
  if (op.operationType === 'log.create') return { ...base, payload: op.payload };
  if (op.operationType === 'log.update') return { ...base, baseVersion: op.baseVersion, payload: op.payload };
  if (op.operationType === 'session.create') return { ...base, payload: op.payload };
  if (op.operationType === 'session.delete') return base;
  return { ...base, baseVersion: op.baseVersion };
}
