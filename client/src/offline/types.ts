import type { EntryType, ExerciseStatus, GoalType, User } from '../api/types';

/** A rep log as the server last confirmed it (the `logs` store holds only these). */
export interface ServerLog {
  id: string;
  exerciseId: string;
  date: string;
  reps: number;
  note: string | null;
  entryType: EntryType;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** A log as the app shows it: the server copy with this device's unsent changes applied. */
export interface LocalLog extends ServerLog {
  /** An operation on it has not been confirmed by the server yet. */
  pending: boolean;
  /** An operation on it needs the user's decision. */
  conflict: boolean;
}

export interface LocalExercise {
  id: string;
  name: string;
  description: string | null;
  icon: string;
  /** Missing in copies saved before timed workouts existed: read as REPS. */
  goalType?: GoalType;
  /** The rep goal (a placeholder for an exercise that was always timed). */
  dailyTarget: number;
  /** The time goal in seconds, for a DURATION exercise. */
  targetSeconds?: number | null;
  status: ExerciseStatus;
  availableFrom: string;
  publishedAt: string;
  deletedAt: string | null;
  statusHistory: { status: ExerciseStatus; changedAt: string }[];
  targetHistory: GoalRow[];
}

export interface GoalRow {
  goalType?: GoalType;
  dailyTarget: number;
  targetSeconds?: number | null;
  changedAt: string;
}

/** A finished timed session as the server confirmed it (the `sessions` store holds only these). */
export interface ServerSession {
  id: string;
  exerciseId: string;
  date: string;
  targetSeconds: number;
  durationSeconds: number;
  extraSeconds: number;
  goalAchieved: boolean;
  startedAt: string;
  completedAt: string;
  entryType: EntryType;
  createdAt: string;
}

export interface LocalSession extends ServerSession {
  pending: boolean;
  conflict: boolean;
}

export interface SessionPayload {
  exerciseId: string;
  date: string;
  targetSeconds: number;
  durationSeconds: number;
  startedAt: string;
  completedAt: string;
  /** The day the user pressed Finish (device clock, user's timezone): only decides NORMAL vs BACKDATED. */
  enteredOn: string;
}

export interface Snapshot {
  exerciseId: string;
  date: string;
  target: number;
}

export type OpStatus = 'pending' | 'syncing' | 'failed' | 'conflict' | 'rejected';

export interface CreatePayload {
  exerciseId: string;
  date: string;
  reps: number;
  note: string | null;
  /** The day the user typed the entry in (device clock, user's timezone): only decides NORMAL vs BACKDATED. */
  enteredOn: string;
}
export type UpdatePayload = Partial<{ reps: number; note: string | null; date: string; exerciseId: string }>;

interface OpBase {
  operationId: string;
  /** Owner. Never sent: the server takes the owner from the session. */
  userId: string;
  entityType: 'log' | 'session';
  entityId: string;
  /** Order of creation on this device (operations on one entry must be applied in order). */
  seq: number;
  /** Statistics generation the operation was made in; a reset elsewhere makes it stale. */
  generation: number;
  status: OpStatus;
  createdAt: string;
  updatedAt: string;
  retryCount: number;
  lastError: string | null;
  /** The server's answer when it needs the user: conflict details or the rejection. */
  result?: ConflictResult | RejectedResult;
}
export type Operation =
  | (OpBase & { operationType: 'log.create'; payload: CreatePayload })
  | (OpBase & {
      operationType: 'log.update';
      baseVersion: number;
      payload: UpdatePayload;
      /** The whole entry as edited, so it can still be shown (and re-sent) if the server lost it. */
      local?: ServerLog;
    })
  | (OpBase & { operationType: 'log.delete'; baseVersion: number; payload: Record<string, never> })
  | (OpBase & { operationType: 'session.create'; payload: SessionPayload })
  | (OpBase & {
      operationType: 'session.delete';
      payload: Record<string, never>;
      /** The session being deleted, so it can be shown again if the user keeps it. */
      local?: ServerSession;
    });

export interface ConflictResult {
  status: 'conflict';
  code: 'VERSION_MISMATCH' | 'DELETED_ON_SERVER' | 'STALE_GENERATION';
  log: ServerLog | null;
  generation: number;
}
export interface RejectedResult {
  status: 'rejected';
  code: string;
  message: string;
}
export type OpResult =
  | { operationId: string; status: 'applied'; log?: ServerLog | null; session?: ServerSession | null; duplicate?: boolean }
  | ({ operationId: string; duplicate?: boolean } & ConflictResult)
  | ({ operationId: string; duplicate?: boolean } & RejectedResult)
  | { operationId: string; status: 'retry'; code: string };

export interface Meta {
  user: User;
  cursor: number;
  generation: number;
  bootstrapComplete: boolean;
  lastSyncAt: string | null;
  queueSeq: number;
}
