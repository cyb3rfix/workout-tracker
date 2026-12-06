import type { User } from '../api/types';
import { uuid } from '../lib/uuid';
import { deleteDatabase, get, getAll, openDatabase, req, transact } from './idb';
import { dayInTimezone } from './rules';
import type {
  ConflictResult,
  CreatePayload,
  LocalExercise,
  LocalLog,
  LocalSession,
  Meta,
  Operation,
  OpResult,
  ServerLog,
  ServerSession,
  SessionPayload,
  Snapshot,
  UpdatePayload,
} from './types';

/*
 * One IndexedDB database per account ("wt-user-<id>"), so accounts on a shared device never see each
 * other's data, and signing out can drop exactly one of them.
 *
 *   logs       the user's rep logs exactly as the server last confirmed them
 *   exercises  the shared catalogue, with status and target history (for days in the past)
 *   snapshots  the target frozen for each (exercise, day) — the source of "goal completed"
 *   sessions   the user's finished timed sessions as the server confirmed them (added in version 2)
 *   queue      operations made on this device and not yet confirmed by the server
 *   meta       sync cursor, statistics generation, cached profile, last sync time
 *
 * What the app shows is `logs` with the queue applied on top (see `view`). Nothing is ever merged into
 * `logs` locally: a rejected operation simply stops being applied, and a pull or a fresh download
 * replaces `logs` without touching the queue.
 */

export const DB_VERSION = 2;
const STORES = ['logs', 'exercises', 'snapshots', 'sessions', 'queue', 'meta'] as const;
export const userDbName = (userId: string) => `wt-user-${userId}`;

function upgrade(db: IDBDatabase, oldVersion: number) {
  if (oldVersion < 1) {
    const logs = db.createObjectStore('logs', { keyPath: 'id' });
    logs.createIndex('date', 'date');
    logs.createIndex('exercise_date', ['exerciseId', 'date']);
    db.createObjectStore('exercises', { keyPath: 'id' });
    db.createObjectStore('snapshots', { keyPath: 'key' });
    const queue = db.createObjectStore('queue', { keyPath: 'operationId' });
    queue.createIndex('seq', 'seq', { unique: true });
    queue.createIndex('status', 'status');
    queue.createIndex('entityId', 'entityId');
    db.createObjectStore('meta', { keyPath: 'key' });
  }
  if (oldVersion < 2) {
    // Timed sessions. Only adds a store: the logs and the queue of an existing copy are kept as they are.
    // The exercises in that copy lack the goal fields until the next pull, and are read as repetitions.
    const sessions = db.createObjectStore('sessions', { keyPath: 'id' });
    sessions.createIndex('date', 'date');
  }
  // Later versions add `if (oldVersion < 3) { ... }` blocks; existing data and the queue are kept.
}

const snapKey = (exerciseId: string, date: string) => `${exerciseId}|${date}`;
type StoredSnapshot = Snapshot & { key: string };
type StoredMeta = Meta & { key: 'meta' };

/** Operations that still apply to what the user sees (a rejected one has been refused for good). */
const isLive = (op: Operation) => op.status !== 'rejected';
const isSessionOp = (op: Operation): op is Extract<Operation, { operationType: 'session.create' | 'session.delete' }> =>
  op.operationType === 'session.create' || op.operationType === 'session.delete';
const nowIso = () => new Date().toISOString();

export class LocalError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export class LocalStore {
  meta!: Meta;
  logs = new Map<string, ServerLog>();
  exercises = new Map<string, LocalExercise>();
  snapshots = new Map<string, number>();
  sessions = new Map<string, ServerSession>();
  ops: Operation[] = [];
  private cachedView: Map<string, LocalLog> | null = null;
  private cachedSessions: Map<string, LocalSession> | null = null;
  private listeners = new Set<() => void>();
  private closed = false;

  private constructor(
    private db: IDBDatabase,
    public userId: string,
  ) {}

  static async open(user: User): Promise<LocalStore> {
    const db = await openDatabase(userDbName(user.id), DB_VERSION, upgrade);
    const store = new LocalStore(db, user.id);
    await store.reload();
    if (!store.meta) {
      const meta: StoredMeta = { key: 'meta', user, cursor: 0, generation: 0, bootstrapComplete: false, lastSyncAt: null, queueSeq: 0 };
      await transact(db, ['meta'], 'readwrite', (tx) => req(tx.objectStore('meta').put(meta)));
      store.meta = meta;
    }
    // Operations caught "in flight" when the app was closed go back to the queue; the server's
    // idempotency makes resending them safe.
    const stuck = store.ops.filter((o) => o.status === 'syncing');
    if (stuck.length) await store.updateOps(stuck.map((o) => ({ ...o, status: 'pending' as const })));
    return store;
  }

  close() {
    this.closed = true;
    this.db.close();
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  private changed() {
    this.cachedView = null;
    this.cachedSessions = null;
    for (const fn of this.listeners) fn();
  }

  /** Re-reads everything (another tab or the sync engine wrote). */
  async reload() {
    if (this.closed) return;
    const [meta, logs, exercises, snapshots, sessions, ops] = await transact(this.db, [...STORES], 'readonly', (tx) =>
      Promise.all([
        get<StoredMeta>(tx, 'meta', 'meta'),
        getAll<ServerLog>(tx, 'logs'),
        getAll<LocalExercise>(tx, 'exercises'),
        getAll<StoredSnapshot>(tx, 'snapshots'),
        getAll<ServerSession>(tx, 'sessions'),
        getAll<Operation>(tx, 'queue'),
      ]),
    );
    this.sessions = new Map(sessions.map((x) => [x.id, x]));
    if (meta) this.meta = meta;
    this.logs = new Map(logs.map((l) => [l.id, l]));
    this.exercises = new Map(exercises.map((e) => [e.id, e]));
    this.snapshots = new Map(snapshots.map((s) => [s.key, s.target]));
    this.ops = ops.sort((a, b) => a.seq - b.seq);
    this.changed();
  }

  private async reloadQueue() {
    const [meta, ops] = await transact(this.db, ['meta', 'queue'], 'readonly', (tx) =>
      Promise.all([get<StoredMeta>(tx, 'meta', 'meta'), getAll<Operation>(tx, 'queue')]),
    );
    if (meta) this.meta = meta;
    this.ops = ops.sort((a, b) => a.seq - b.seq);
    this.changed();
  }

  // ------------------------------------------------------------------------------------------ reads

  get user() {
    return this.meta.user;
  }
  get today() {
    return dayInTimezone(this.meta.user.timezone);
  }
  snapshot(exerciseId: string, date: string) {
    return this.snapshots.get(snapKey(exerciseId, date));
  }

  /** The logs as the user should see them: confirmed state plus this device's unconfirmed changes. */
  view(): Map<string, LocalLog> {
    if (this.cachedView) return this.cachedView;
    const out = new Map<string, LocalLog>();
    for (const l of this.logs.values()) out.set(l.id, { ...l, pending: false, conflict: false });
    for (const op of this.ops) {
      if (!isLive(op) || isSessionOp(op)) continue;
      const conflict = op.status === 'conflict';
      const cur = out.get(op.entityId);
      if (op.operationType === 'log.create') {
        const p = op.payload;
        out.set(op.entityId, {
          id: op.entityId,
          exerciseId: p.exerciseId,
          date: p.date,
          reps: p.reps,
          note: p.note,
          entryType: p.date < p.enteredOn ? 'BACKDATED' : 'NORMAL',
          version: 1,
          createdAt: op.createdAt,
          updatedAt: op.updatedAt,
          pending: true,
          conflict,
        });
      } else if (op.operationType === 'log.update') {
        // An edit of an entry the server no longer has stays visible while the user decides.
        const base = cur ?? (conflict && op.local ? { ...op.local, pending: true, conflict: true } : null);
        if (!base) continue;
        const next = { ...base, ...definedOnly(op.payload), updatedAt: op.updatedAt, pending: true, conflict: base.conflict || conflict };
        if (next.date !== base.date) next.entryType = next.date < dayInTimezone(this.user.timezone, base.createdAt) ? 'BACKDATED' : 'NORMAL';
        out.set(op.entityId, next);
      } else if (op.operationType === 'log.delete') {
        out.delete(op.entityId);
      }
    }
    this.cachedView = out;
    return out;
  }

  /** Timed sessions as the user should see them: confirmed ones plus this device's unconfirmed ones. */
  sessionView(): Map<string, LocalSession> {
    if (this.cachedSessions) return this.cachedSessions;
    const out = new Map<string, LocalSession>();
    for (const x of this.sessions.values()) out.set(x.id, { ...x, pending: false, conflict: false });
    for (const op of this.ops) {
      if (!isLive(op)) continue;
      const conflict = op.status === 'conflict';
      if (op.operationType === 'session.create') {
        out.set(op.entityId, { ...sessionFromPayload(op.entityId, op.payload, op.createdAt), pending: true, conflict });
      } else if (op.operationType === 'session.delete') {
        // A delete waiting for the user's decision keeps the session visible, marked.
        const cur = out.get(op.entityId) ?? (conflict && op.local ? { ...op.local, pending: true, conflict } : undefined);
        if (conflict && cur) out.set(op.entityId, { ...cur, pending: true, conflict: true });
        else out.delete(op.entityId);
      }
    }
    this.cachedSessions = out;
    return out;
  }

  pendingCount() {
    return this.ops.filter((o) => o.status === 'pending' || o.status === 'syncing' || o.status === 'failed').length;
  }
  issues() {
    return this.ops.filter((o) => o.status === 'conflict' || o.status === 'rejected');
  }

  // ------------------------------------------------------------------------------- local changes

  /** Adds operations atomically and only resolves once they are on disk. */
  private async enqueue(build: (ctx: { entityOps: Operation[]; meta: StoredMeta }) => { add: Operation[]; remove?: string[]; put?: Operation[] }, entityId: string) {
    await transact(this.db, ['queue', 'meta'], 'readwrite', async (tx) => {
      const queue = tx.objectStore('queue');
      const [meta, entityOps] = await Promise.all([
        get<StoredMeta>(tx, 'meta', 'meta'),
        req(queue.index('entityId').getAll(entityId) as IDBRequest<Operation[]>),
      ]);
      const m = meta!;
      const plan = build({ entityOps: entityOps.sort((a, b) => a.seq - b.seq), meta: m });
      for (const id of plan.remove ?? []) queue.delete(id);
      for (const op of plan.put ?? []) queue.put(op);
      for (const op of plan.add) {
        op.seq = ++m.queueSeq;
        queue.add(op);
      }
      tx.objectStore('meta').put(m);
    });
    await this.reloadQueue();
  }

  private newOp<T extends Operation['operationType']>(type: T, entityId: string, generation: number, entityType: 'log' | 'session' = 'log') {
    const at = nowIso();
    return {
      operationId: uuid(),
      userId: this.userId,
      entityType,
      entityId,
      operationType: type,
      seq: 0,
      generation,
      status: 'pending' as const,
      createdAt: at,
      updatedAt: at,
      retryCount: 0,
      lastError: null,
    };
  }

  async createLog(input: { exerciseId: string; date: string; reps: number; note: string | null }): Promise<LocalLog> {
    const entityId = uuid();
    const payload: CreatePayload = { ...input, enteredOn: this.today };
    await this.enqueue(({ meta }) => ({ add: [{ ...this.newOp('log.create', entityId, meta.generation), payload }] }), entityId);
    return this.view().get(entityId)!;
  }

  async updateLog(id: string, change: UpdatePayload): Promise<LocalLog> {
    const current = this.view().get(id);
    if (!current) throw new LocalError('NOT_FOUND', 'Log not found');
    await this.enqueue(({ entityOps, meta }) => {
      const last = entityOps.at(-1);
      const editable = last && last.status === 'pending';
      // Not sent yet: fold the edit into it instead of queueing a second operation.
      if (editable && last.operationType === 'log.create') {
        return { add: [], put: [{ ...last, payload: { ...last.payload, ...definedOnly(change) }, updatedAt: nowIso() }] };
      }
      if (editable && last.operationType === 'log.update') {
        const local = { ...(last.local ?? strip(current)), ...definedOnly(change) };
        return { add: [], put: [{ ...last, payload: { ...last.payload, ...definedOnly(change) }, local, updatedAt: nowIso() }] };
      }
      const op: Operation = {
        ...this.newOp('log.update', id, meta.generation),
        baseVersion: this.logs.get(id)?.version ?? 1,
        payload: change,
        local: { ...strip(current), ...definedOnly(change) },
      };
      return { add: [op] };
    }, id);
    return this.view().get(id)!;
  }

  /**
   * Records a finished timed session. The id is made by the caller when the timer starts, so pressing
   * Finish twice (or a retry after the app was closed) can never store it twice.
   */
  async createSession(id: string, payload: Omit<SessionPayload, 'enteredOn'>): Promise<LocalSession> {
    const existing = this.sessionView().get(id);
    if (existing) return existing;
    const full: SessionPayload = { ...payload, enteredOn: this.today < payload.date ? payload.date : this.today };
    await this.enqueue(({ entityOps, meta }) => {
      // Already queued by another tab in the meantime.
      if (entityOps.some((o) => o.operationType === 'session.create' && isLive(o))) return { add: [] };
      return { add: [{ ...this.newOp('session.create', id, meta.generation, 'session'), payload: full }] };
    }, id);
    return this.sessionView().get(id)!;
  }

  async deleteSession(id: string): Promise<void> {
    if (!this.sessionView().has(id)) throw new LocalError('NOT_FOUND', 'Session not found');
    const local = this.sessions.get(id);
    await this.enqueue(({ entityOps, meta }) => {
      const live = entityOps.filter(isLive);
      // Never sent: deleting it means it never happened.
      if (live.length && live.every((o) => o.status === 'pending') && live[0].operationType === 'session.create') {
        return { add: [], remove: live.map((o) => o.operationId) };
      }
      return { add: [{ ...this.newOp('session.delete', id, meta.generation, 'session'), payload: {}, local }] };
    }, id);
  }

  async deleteLog(id: string): Promise<void> {
    if (!this.view().has(id)) throw new LocalError('NOT_FOUND', 'Log not found');
    await this.enqueue(({ entityOps, meta }) => {
      const unsent = entityOps.filter((o) => o.status === 'pending');
      const all = entityOps.filter(isLive);
      // Everything about this entry is still unsent: deleting it means it never happened.
      if (all.length && unsent.length === all.length && all[0].operationType === 'log.create') {
        return { add: [], remove: all.map((o) => o.operationId) };
      }
      // Unsent edits are pointless once the entry is deleted; the delete is based on what they were based on.
      const edits = unsent.filter((o) => o.operationType === 'log.update');
      const firstEdit = edits[0] as Extract<Operation, { operationType: 'log.update' }> | undefined;
      const baseVersion = firstEdit?.baseVersion ?? this.logs.get(id)?.version ?? 1;
      return {
        remove: edits.map((o) => o.operationId),
        add: [{ ...this.newOp('log.delete', id, meta.generation), baseVersion, payload: {} }],
      };
    }, id);
  }

  // ------------------------------------------------------------------------- conflicts and issues

  /** Accepts the server's version: this device's changes to the entry are dropped. */
  async keepServer(operationId: string) {
    const op = this.ops.find((o) => o.operationId === operationId);
    if (!op) return;
    const ids = this.ops.filter((o) => o.entityId === op.entityId).map((o) => o.operationId);
    await transact(this.db, ['queue'], 'readwrite', (tx) => {
      for (const id of ids) tx.objectStore('queue').delete(id);
    });
    await this.reloadQueue();
  }

  /** Re-sends this device's version of the entry on top of the server's current one. */
  async keepMine(operationId: string) {
    const op = this.ops.find((o) => o.operationId === operationId);
    if (!op || op.status !== 'conflict') return;
    const result = op.result as ConflictResult;
    const entityOps = this.ops.filter((o) => o.entityId === op.entityId);
    const generation = Math.max(this.meta.generation, result.generation);
    if (isSessionOp(op)) {
      // A session made (or deleted) before the statistics were reset on another device: send it again in
      // the new generation. A re-created session counts again; a repeated delete of a gone one is harmless.
      const again: Operation =
        op.operationType === 'session.create'
          ? { ...this.newOp('session.create', op.entityId, generation, 'session'), payload: op.payload }
          : { ...this.newOp('session.delete', op.entityId, generation, 'session'), payload: {}, local: op.local };
      await this.enqueue(() => ({ remove: entityOps.map((o) => o.operationId), add: [again] }), op.entityId);
      return;
    }
    const mine = this.view().get(op.entityId);
    let replacement: Operation | null = null;
    if (mine && result.log) {
      replacement = {
        ...this.newOp('log.update', op.entityId, generation),
        baseVersion: result.log.version,
        payload: { reps: mine.reps, note: mine.note, date: mine.date, exerciseId: mine.exerciseId },
        local: strip(mine),
      };
    } else if (mine) {
      // Gone from the server (deleted elsewhere, or erased by a reset): add it again.
      const createdOn = dayInTimezone(this.user.timezone, mine.createdAt);
      replacement = {
        ...this.newOp('log.create', op.entityId, generation),
        payload: { exerciseId: mine.exerciseId, date: mine.date, reps: mine.reps, note: mine.note, enteredOn: createdOn < mine.date ? mine.date : createdOn },
      };
    } else if (result.log) {
      replacement = { ...this.newOp('log.delete', op.entityId, generation), baseVersion: result.log.version, payload: {} };
    }
    await this.enqueue(() => ({ remove: entityOps.map((o) => o.operationId), add: replacement ? [replacement] : [] }), op.entityId);
  }

  /** Removes a refused operation from the list (its change was never applied). */
  async dismiss(operationId: string) {
    const op = this.ops.find((o) => o.operationId === operationId);
    if (!op) return;
    // A refused new entry takes the later edits of that entry with it: there is nothing to edit.
    const ids =
      op.operationType === 'log.create' || op.operationType === 'session.create'
        ? this.ops.filter((o) => o.entityId === op.entityId).map((o) => o.operationId)
        : [operationId];
    await transact(this.db, ['queue'], 'readwrite', (tx) => {
      for (const id of ids) tx.objectStore('queue').delete(id);
    });
    await this.reloadQueue();
  }

  /**
   * This device reset the statistics and the server confirmed it: the server erased every entry and
   * frozen target, and what was queued before belongs to the erased data.
   */
  async applyReset(generation: number) {
    const stale = this.ops.filter((o) => o.generation < generation);
    await transact(this.db, ['queue', 'meta', 'logs', 'snapshots', 'sessions'], 'readwrite', async (tx) => {
      for (const o of stale) tx.objectStore('queue').delete(o.operationId);
      tx.objectStore('logs').clear();
      tx.objectStore('snapshots').clear();
      tx.objectStore('sessions').clear();
      const meta = (await get<StoredMeta>(tx, 'meta', 'meta'))!;
      // New entries belong to the new generation even before the next pull confirms it.
      if (meta.generation < generation) tx.objectStore('meta').put({ ...meta, generation });
    });
    await this.reload();
  }

  // --------------------------------------------------------------------------- used by the sync engine

  async readQueue(): Promise<Operation[]> {
    const ops = await transact(this.db, ['queue'], 'readonly', (tx) => getAll<Operation>(tx, 'queue'));
    return ops.sort((a, b) => a.seq - b.seq);
  }

  async updateOps(ops: Operation[]) {
    await transact(this.db, ['queue'], 'readwrite', (tx) => {
      for (const o of ops) tx.objectStore('queue').put(o);
    });
    await this.reloadQueue();
  }

  /** Stores the server's answers for a batch in one transaction. */
  async applyResults(sent: Operation[], results: OpResult[], generation: number) {
    const byId = new Map(results.map((r) => [r.operationId, r]));
    await transact(this.db, ['queue', 'logs', 'sessions', 'meta'], 'readwrite', async (tx) => {
      const queue = tx.objectStore('queue');
      const logs = tx.objectStore('logs');
      const sessions = tx.objectStore('sessions');
      const [all, meta] = await Promise.all([getAll<Operation>(tx, 'queue'), get<StoredMeta>(tx, 'meta', 'meta')]);
      const current = new Map(all.map((o) => [o.operationId, o]));
      const at = nowIso();
      for (const s of sent) {
        const op = current.get(s.operationId);
        if (!op) continue;
        const r = byId.get(op.operationId);
        if (!r || r.status === 'retry') {
          queue.put({ ...op, status: 'failed', retryCount: op.retryCount + 1, lastError: r ? r.code : 'NO_RESULT', updatedAt: at });
          continue;
        }
        if (r.status === 'applied' && isSessionOp(op)) {
          queue.delete(op.operationId);
          current.delete(op.operationId);
          if (r.session) sessions.put(r.session);
          else sessions.delete(op.entityId);
          continue;
        }
        if (r.status === 'conflict' && isSessionOp(op)) {
          // The statistics were reset on another device: what this device had confirmed is gone too.
          sessions.delete(op.entityId);
          const result: ConflictResult = { status: 'conflict', code: r.code, log: null, generation: r.generation };
          queue.put({ ...op, status: 'conflict', result, lastError: r.code, updatedAt: at });
          continue;
        }
        if (r.status === 'applied') {
          queue.delete(op.operationId);
          current.delete(op.operationId);
          if (r.log) logs.put(r.log);
          else logs.delete(op.entityId);
          // Later edits of the same entry were based on the version this one replaced.
          if ((op.operationType === 'log.update' || op.operationType === 'log.delete') && r.log) {
            for (const later of current.values()) {
              if (later.entityId === op.entityId && later.seq > op.seq && 'baseVersion' in later && later.baseVersion === op.baseVersion) {
                const rebased = { ...later, baseVersion: r.log.version } as Operation;
                current.set(later.operationId, rebased);
                queue.put(rebased);
              }
            }
          }
          continue;
        }
        if (r.status === 'conflict') {
          if (r.log) logs.put(r.log);
          else if (r.code === 'DELETED_ON_SERVER') logs.delete(op.entityId);
          const result: ConflictResult = { status: 'conflict', code: r.code, log: r.log, generation: r.generation };
          queue.put({ ...op, status: 'conflict', result, lastError: r.code, updatedAt: at });
          continue;
        }
        queue.put({ ...op, status: 'rejected', result: { status: 'rejected', code: r.code, message: r.message }, lastError: r.code, updatedAt: at });
      }
      if (meta && meta.generation !== generation) tx.objectStore('meta').put({ ...meta, generation });
    });
    await this.reload();
  }

  /** Replaces the downloaded state with a fresh copy from the server. The queue is kept. */
  async replaceAll(data: {
    user: User;
    cursor: number;
    generation: number;
    exercises: LocalExercise[];
    snapshots: Snapshot[];
    logs: ServerLog[];
    sessions: ServerSession[];
  }) {
    await transact(this.db, [...STORES], 'readwrite', async (tx) => {
      const meta = (await get<StoredMeta>(tx, 'meta', 'meta'))!;
      for (const s of ['logs', 'exercises', 'snapshots', 'sessions'] as const) tx.objectStore(s).clear();
      for (const l of data.logs) tx.objectStore('logs').put(l);
      for (const x of data.sessions) tx.objectStore('sessions').put(x);
      for (const e of data.exercises) tx.objectStore('exercises').put(e);
      for (const s of data.snapshots) tx.objectStore('snapshots').put({ ...s, key: snapKey(s.exerciseId, s.date) });
      tx.objectStore('meta').put({
        ...meta,
        user: data.user,
        cursor: data.cursor,
        generation: data.generation,
        bootstrapComplete: true,
        lastSyncAt: nowIso(),
      });
    });
    await this.reload();
  }

  /** Applies one page of server changes and moves the cursor, atomically. */
  async applyPull(page: {
    cursor: number;
    user: User;
    generation: number;
    logs: ServerLog[];
    deletedLogIds: string[];
    exercises: LocalExercise[];
    deletedExerciseIds: string[];
    snapshots: Snapshot[];
    /** Missing from a server that predates timed workouts. */
    sessions?: ServerSession[];
    deletedSessionIds?: string[];
  }) {
    await transact(this.db, [...STORES], 'readwrite', async (tx) => {
      const meta = (await get<StoredMeta>(tx, 'meta', 'meta'))!;
      for (const x of page.sessions ?? []) tx.objectStore('sessions').put(x);
      for (const id of page.deletedSessionIds ?? []) tx.objectStore('sessions').delete(id);
      for (const l of page.logs) tx.objectStore('logs').put(l);
      for (const id of page.deletedLogIds) tx.objectStore('logs').delete(id);
      for (const e of page.exercises) tx.objectStore('exercises').put(e);
      for (const id of page.deletedExerciseIds) tx.objectStore('exercises').delete(id);
      for (const s of page.snapshots) tx.objectStore('snapshots').put({ ...s, key: snapKey(s.exerciseId, s.date) });
      tx.objectStore('meta').put({ ...meta, user: page.user, cursor: page.cursor, generation: page.generation });
    });
  }

  /** The profile changed through the API (e.g. a new timezone moves "today"); the next pull confirms it. */
  async adoptUser(user: User) {
    await transact(this.db, ['meta'], 'readwrite', async (tx) => {
      const meta = (await get<StoredMeta>(tx, 'meta', 'meta'))!;
      tx.objectStore('meta').put({ ...meta, user });
    });
    await this.reload();
  }

  async markSynced() {
    await transact(this.db, ['meta'], 'readwrite', async (tx) => {
      const meta = (await get<StoredMeta>(tx, 'meta', 'meta'))!;
      tx.objectStore('meta').put({ ...meta, lastSyncAt: nowIso() });
    });
    await this.reload();
  }
}

const definedOnly = <T extends object>(o: T): Partial<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

const strip = ({ pending: _p, conflict: _c, ...log }: LocalLog): ServerLog => log;

/** How an unconfirmed session is shown: the server works out the same numbers when it stores it. */
function sessionFromPayload(id: string, p: SessionPayload, createdAt: string): ServerSession {
  return {
    id,
    exerciseId: p.exerciseId,
    date: p.date,
    targetSeconds: p.targetSeconds,
    durationSeconds: p.durationSeconds,
    extraSeconds: Math.max(0, p.durationSeconds - p.targetSeconds),
    goalAchieved: p.durationSeconds >= p.targetSeconds,
    startedAt: p.startedAt,
    completedAt: p.completedAt,
    entryType: p.date < p.enteredOn ? 'BACKDATED' : 'NORMAL',
    createdAt,
  };
}

export async function deleteUserData(userId: string) {
  await deleteDatabase(userDbName(userId));
}
