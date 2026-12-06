import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../db.js';
import { addDays, dayInTimezone } from '../lib/dates.js';
import { HttpError } from '../lib/errors.js';
import { daySchema, idSchema, noteSchema, repsSchema, sessionPayloadSchema } from '../lib/validation.js';
import { publicUser } from '../routes/serializers.js';
import { createLogTx, deleteLogTx, updateLogTx } from './logs.js';
import { createSessionTx, deleteSessionTx, sessionDTO, sessionSelect } from './sessions.js';

/*
 * Offline sync protocol (see README → "Offline mode and sync").
 *
 *  - Bootstrap: GET /sync/bootstrap (catalogue, target snapshots, cursor) + GET /sync/logs pages.
 *  - Pull:      GET /sync/pull?cursor=N returns the *current* state of everything that changed after
 *               change number N. Numbers come from the database (SyncChange.seq), never from a device clock.
 *  - Push:      POST /sync/push applies queued operations one by one, each in its own transaction together
 *               with its idempotency record, so a replay returns the first result and one bad operation
 *               never blocks the others.
 */

type User = { id: string; timezone: string; createdAt: Date };
type Tx = Prisma.TransactionClient;

const logSelect = {
  id: true,
  exerciseId: true,
  date: true,
  reps: true,
  note: true,
  entryType: true,
  version: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.RepLogSelect;
type LogRow = Prisma.RepLogGetPayload<{ select: typeof logSelect }>;

export const logDTO = (l: LogRow) => ({
  id: l.id,
  exerciseId: l.exerciseId,
  date: l.date,
  reps: l.reps,
  note: l.note,
  entryType: l.entryType,
  version: l.version,
  createdAt: l.createdAt.toISOString(),
  updatedAt: l.updatedAt.toISOString(),
});

const exerciseSelect = {
  id: true,
  name: true,
  description: true,
  icon: true,
  goalType: true,
  dailyTarget: true,
  targetSeconds: true,
  status: true,
  availableFrom: true,
  publishedAt: true,
  deletedAt: true,
  statusHistory: { orderBy: { changedAt: 'asc' }, select: { status: true, changedAt: true } },
  targetHistory: { orderBy: { changedAt: 'asc' }, select: { goalType: true, dailyTarget: true, targetSeconds: true, changedAt: true } },
} satisfies Prisma.ExerciseSelect;
type ExerciseRow = Prisma.ExerciseGetPayload<{ select: typeof exerciseSelect }>;

/** Exercises are shared, non-personal data: every user receives the whole catalogue, with its history. */
const exerciseDTO = (e: ExerciseRow) => ({
  id: e.id,
  name: e.name,
  description: e.description,
  icon: e.icon,
  goalType: e.goalType,
  dailyTarget: e.dailyTarget,
  targetSeconds: e.targetSeconds,
  status: e.status,
  availableFrom: e.availableFrom,
  publishedAt: e.publishedAt.toISOString(),
  deletedAt: e.deletedAt?.toISOString() ?? null,
  statusHistory: e.statusHistory.map((h) => ({ status: h.status, changedAt: h.changedAt.toISOString() })),
  targetHistory: e.targetHistory.map((h) => ({
    goalType: h.goalType,
    dailyTarget: h.dailyTarget,
    targetSeconds: h.targetSeconds,
    changedAt: h.changedAt.toISOString(),
  })),
});

async function maxSeq() {
  const r = await prisma.syncChange.aggregate({ _max: { seq: true } });
  return r._max.seq ?? 0;
}

async function account(userId: string) {
  const u = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  return { user: publicUser(u), generation: u.dataGeneration };
}

/** Everything except the logs (which come in pages). The cursor is read first: anything changed meanwhile is pulled again. */
export async function bootstrap(user: User) {
  const cursor = await maxSeq();
  const [me, exercises, snapshots, logCount, sessions] = await Promise.all([
    account(user.id),
    prisma.exercise.findMany({ orderBy: { publishedAt: 'asc' }, select: exerciseSelect }),
    prisma.dailyExerciseTarget.findMany({ where: { userId: user.id }, select: { exerciseId: true, date: true, target: true } }),
    prisma.repLog.count({ where: { userId: user.id } }),
    // Timed sessions are few (at most a handful a day), so they come whole with the bootstrap.
    prisma.durationSession.findMany({ where: { userId: user.id }, orderBy: { startedAt: 'asc' }, select: sessionSelect }),
  ]);
  return { cursor, ...me, exercises: exercises.map(exerciseDTO), snapshots, logCount, sessions: sessions.map(sessionDTO) };
}

/** The user's logs in id order (keyset pagination, stable while logs are added). */
export async function logsPage(user: User, after: string | undefined, limit: number) {
  const rows = await prisma.repLog.findMany({
    where: { userId: user.id, ...(after ? { id: { gt: after } } : {}) },
    orderBy: { id: 'asc' },
    take: limit,
    select: logSelect,
  });
  return { items: rows.map(logDTO), next: rows.length === limit ? rows.at(-1)!.id : null };
}

export async function pull(user: User, cursor: number, limit: number) {
  const top = await maxSeq();
  // A cursor from the future means the database was replaced (e.g. restored from a backup): start over.
  if (cursor > top) return { resync: true as const, reason: 'CURSOR_AHEAD' };

  const rows = await prisma.syncChange.findMany({
    where: { seq: { gt: cursor, lte: top }, OR: [{ userId: user.id }, { userId: null }] },
    orderBy: { seq: 'asc' },
    take: limit + 1,
  });
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  // Without more pages the cursor jumps to the top, past other users' changes.
  const next = hasMore ? page.at(-1)!.seq : top;

  // A reset removed every log at once: a fresh bootstrap is smaller and simpler than replaying it.
  if (page.some((c) => c.entityType === 'RESET')) return { resync: true as const, reason: 'RESET' };

  const logIds = [...new Set(page.filter((c) => c.entityType === 'LOG').map((c) => c.entityId))];
  const exerciseIds = [...new Set(page.filter((c) => c.entityType === 'EXERCISE').map((c) => c.entityId))];
  const sessionIds = [...new Set(page.filter((c) => c.entityType === 'SESSION').map((c) => c.entityId))];
  const today = dayInTimezone(user.timezone);

  const [me, logs, exercises, sessions] = await Promise.all([
    account(user.id),
    logIds.length ? prisma.repLog.findMany({ where: { id: { in: logIds }, userId: user.id }, select: logSelect }) : [],
    exerciseIds.length ? prisma.exercise.findMany({ where: { id: { in: exerciseIds } }, select: exerciseSelect }) : [],
    sessionIds.length ? prisma.durationSession.findMany({ where: { id: { in: sessionIds }, userId: user.id }, select: sessionSelect }) : [],
  ]);

  // Target snapshots of the (exercise, day) pairs touched by these logs, and today's snapshots of exercises
  // whose target an admin changed (that rewrites today's snapshot). Snapshots of days without logs are irrelevant.
  const pairs = new Set(logs.map((l) => `${l.exerciseId}|${l.date}`));
  const snapshots = !logs.length && !exerciseIds.length ? [] : (
    await prisma.dailyExerciseTarget.findMany({
      where: {
        userId: user.id,
        OR: [
          ...(logs.length ? [{ date: { in: [...new Set(logs.map((l) => l.date))] } }] : []),
          ...(exerciseIds.length ? [{ exerciseId: { in: exerciseIds }, date: { gte: addDays(today, -1) } }] : []),
        ],
      },
      select: { exerciseId: true, date: true, target: true },
    })
  ).filter((s) => pairs.has(`${s.exerciseId}|${s.date}`) || exerciseIds.includes(s.exerciseId));

  const foundLogs = new Set(logs.map((l) => l.id));
  const foundExercises = new Set(exercises.map((e) => e.id));
  const foundSessions = new Set(sessions.map((x) => x.id));
  return {
    cursor: next,
    hasMore,
    ...me,
    logs: logs.map(logDTO),
    deletedLogIds: logIds.filter((id) => !foundLogs.has(id)),
    exercises: exercises.map(exerciseDTO),
    deletedExerciseIds: exerciseIds.filter((id) => !foundExercises.has(id)),
    snapshots,
    sessions: sessions.map(sessionDTO),
    deletedSessionIds: sessionIds.filter((id) => !foundSessions.has(id)),
  };
}

// ---------------------------------------------------------------------------------------------- push

const base = { operationId: z.string().uuid(), generation: z.number().int().min(0) };
const opSchema = z.discriminatedUnion('type', [
  z
    .object({
      ...base,
      type: z.literal('log.create'),
      entityId: z.string().uuid(),
      payload: z
        .object({ exerciseId: idSchema, date: daySchema, reps: repsSchema, note: noteSchema, enteredOn: daySchema.optional() })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...base,
      type: z.literal('log.update'),
      entityId: idSchema,
      baseVersion: z.number().int().min(1),
      payload: z
        .object({ reps: repsSchema.optional(), note: noteSchema, date: daySchema.optional(), exerciseId: idSchema.optional() })
        .strict()
        .refine((d) => Object.values(d).some((v) => v !== undefined), 'Nothing to update'),
    })
    .strict(),
  z.object({ ...base, type: z.literal('log.delete'), entityId: idSchema, baseVersion: z.number().int().min(1) }).strict(),
  // A finished timed session. Sessions are never edited, only created (idempotent on the id) and deleted.
  z
    .object({
      ...base,
      type: z.literal('session.create'),
      entityId: z.string().uuid(),
      payload: sessionPayloadSchema.extend({ enteredOn: daySchema.optional() }).strict(),
    })
    .strict(),
  z.object({ ...base, type: z.literal('session.delete'), entityId: idSchema }).strict(),
]);
type Operation = z.infer<typeof opSchema>;

export type OpResult =
  | { operationId: string; status: 'applied'; log: ReturnType<typeof logDTO> | null; duplicate?: boolean }
  | { operationId: string; status: 'applied'; session: ReturnType<typeof sessionDTO> | null; duplicate?: boolean }
  | { operationId: string; status: 'conflict'; code: 'VERSION_MISMATCH' | 'DELETED_ON_SERVER' | 'STALE_GENERATION'; log: ReturnType<typeof logDTO> | null; generation: number; duplicate?: boolean }
  | { operationId: string; status: 'rejected'; code: string; message: string; details?: unknown; duplicate?: boolean }
  | { operationId: string; status: 'retry'; code: string };

const isUnique = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

async function storedResult(userId: string, operationId: string): Promise<OpResult | null> {
  const done = await prisma.syncOperation.findUnique({ where: { userId_operationId: { userId, operationId } } });
  return done ? ({ ...JSON.parse(done.result), duplicate: true } as OpResult) : null;
}

async function remember(tx: Tx, userId: string, op: { operationId: string; type: string }, result: OpResult) {
  await tx.syncOperation.create({
    data: { userId, operationId: op.operationId, type: op.type, status: result.status, result: JSON.stringify(result) },
  });
}

async function applyInTx(tx: Tx, user: User, op: Operation): Promise<OpResult> {
  const { operationId } = op;
  const { dataGeneration: generation } = await tx.user.findUniqueOrThrow({ where: { id: user.id }, select: { dataGeneration: true } });
  // The user reset their statistics after this operation was queued: applying it would bring old data back.
  if (op.generation !== generation) {
    // A session recorded before a reset elsewhere is not stored on its own: the user decides on that device
    // whether to keep it (re-sent in the new generation) or let the reset remove it.
    const current = op.type === 'log.create' || op.type === 'session.create' || op.type === 'session.delete' ? null : await tx.repLog.findFirst({ where: { id: op.entityId, userId: user.id }, select: logSelect });
    return { operationId, status: 'conflict', code: 'STALE_GENERATION', log: current ? logDTO(current) : null, generation };
  }

  if (op.type === 'session.create') {
    const { session } = await createSessionTx(tx, user, { id: op.entityId, ...op.payload });
    return { operationId, status: 'applied', session: sessionDTO(session) };
  }
  if (op.type === 'session.delete') {
    await deleteSessionTx(tx, user.id, op.entityId); // already gone: same outcome
    return { operationId, status: 'applied', session: null };
  }

  if (op.type === 'log.create') {
    const log = await createLogTx(tx, user, { id: op.entityId, clientRequestId: operationId, ...op.payload });
    return { operationId, status: 'applied', log: logDTO(log) };
  }

  // Ownership is part of the lookup: another user's log id behaves exactly like a missing one.
  const log = await tx.repLog.findFirst({ where: { id: op.entityId, userId: user.id } });
  if (op.type === 'log.delete') {
    if (!log) return { operationId, status: 'applied', log: null }; // already gone: same outcome
    if (log.version !== op.baseVersion) return { operationId, status: 'conflict', code: 'VERSION_MISMATCH', log: logDTO(log), generation };
    await deleteLogTx(tx, user.id, log);
    return { operationId, status: 'applied', log: null };
  }
  if (!log) return { operationId, status: 'conflict', code: 'DELETED_ON_SERVER', log: null, generation };
  if (log.version !== op.baseVersion) return { operationId, status: 'conflict', code: 'VERSION_MISMATCH', log: logDTO(log), generation };
  const updated = await updateLogTx(tx, user, log, op.payload);
  return { operationId, status: 'applied', log: logDTO(updated) };
}

/** Applies one operation exactly once. Business-rule failures are stored too, so a replay gets the same answer. */
export async function applyOperation(user: User, raw: unknown): Promise<OpResult> {
  const id = (raw as { operationId?: unknown })?.operationId;
  const operationId = typeof id === 'string' ? id : '';
  const parsed = opSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      operationId,
      status: 'rejected',
      code: 'VALIDATION_ERROR',
      message: issue?.message ?? 'Invalid operation',
      details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    };
  }
  const op = parsed.data;

  const previous = await storedResult(user.id, op.operationId);
  if (previous) return previous;

  try {
    return await prisma.$transaction(async (tx) => {
      const result = await applyInTx(tx, user, op);
      await remember(tx, user.id, op, result);
      return result;
    });
  } catch (err) {
    if (err instanceof HttpError && err.status < 500) {
      const result: OpResult = { operationId: op.operationId, status: 'rejected', code: err.code, message: err.message, details: err.details };
      try {
        await prisma.$transaction((tx) => remember(tx, user.id, op, result));
      } catch (e) {
        if (!isUnique(e)) throw e;
        return (await storedResult(user.id, op.operationId)) ?? result;
      }
      return result;
    }
    if (isUnique(err)) {
      // A concurrent copy of this operation won the race (or its log id is somebody else's).
      const winner = await storedResult(user.id, op.operationId);
      if (winner) return winner;
      if (op.type === 'log.create' || op.type === 'session.create') {
        return { operationId: op.operationId, status: 'rejected', code: 'ID_TAKEN', message: 'This entry id is already in use' };
      }
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError || err instanceof Prisma.PrismaClientUnknownRequestError) {
      // Busy database and similar: not the operation's fault, the client retries later.
      console.error(err);
      return { operationId: op.operationId, status: 'retry', code: 'TEMPORARY_FAILURE' };
    }
    throw err;
  }
}

export async function push(user: User, operations: unknown[]) {
  const results: OpResult[] = [];
  // In order: an edit queued after a create must see it. Once an operation on an entry is not applied,
  // the later ones on the same entry wait (not stored): they were made on top of it.
  const blocked = new Set<string>();
  for (const op of operations) {
    const entityId = (op as { entityId?: unknown })?.entityId;
    const key = typeof entityId === 'string' ? entityId : null;
    if (key && blocked.has(key)) {
      const id = (op as { operationId?: unknown }).operationId;
      results.push({ operationId: typeof id === 'string' ? id : '', status: 'retry', code: 'BLOCKED' });
      continue;
    }
    const result = await applyOperation(user, op);
    if (key && result.status !== 'applied') blocked.add(key);
    results.push(result);
  }
  const { generation } = await account(user.id);
  return { results, generation };
}
