import { beforeEach, describe, expect, it } from 'vitest';
import { addDays, dayInTimezone } from '../src/lib/dates.js';
import { adminAgent, app, createExercise, logReps, prisma, request, resetDb, userAgent, uuid } from './helpers.js';

beforeEach(resetDb);

const today = () => dayInTimezone('UTC');
const ago = (n: number) => addDays(today(), -n);
const DAY_MS = 86_400_000;
type Agent = ReturnType<typeof request.agent>;

async function setup() {
  const admin = await adminAgent();
  const pushups = await createExercise(admin, { name: 'Push-ups', dailyTarget: 20, availableFrom: ago(40) });
  const squats = await createExercise(admin, { name: 'Squats', dailyTarget: 30, availableFrom: ago(40) });
  const since = { changedAt: new Date(Date.now() - 40 * DAY_MS) };
  await prisma.exerciseStatusHistory.updateMany({ data: since });
  await prisma.exerciseTargetHistory.updateMany({ data: since });
  const alice = await userAgent('alice');
  await prisma.user.update({ where: { id: alice.user.id }, data: { createdAt: new Date(Date.now() - 10 * DAY_MS) } });
  return { admin, pushups, squats, alice };
}

/** A second device of the same user: its own cookie jar. */
async function secondDevice(username: string) {
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ username, password: 'Passw0rd!', portal: 'user' }).expect(200);
  return agent;
}

const createOp = (exerciseId: string, reps: number, extra: Record<string, unknown> = {}, generation = 0) => ({
  operationId: uuid(),
  type: 'log.create',
  entityId: uuid(),
  generation,
  payload: { exerciseId, date: today(), reps, note: null, ...extra },
});
const updateOp = (entityId: string, baseVersion: number, payload: Record<string, unknown>, generation = 0) => ({
  operationId: uuid(),
  type: 'log.update',
  entityId,
  baseVersion,
  generation,
  payload,
});
const deleteOp = (entityId: string, baseVersion: number, generation = 0) => ({ operationId: uuid(), type: 'log.delete', entityId, baseVersion, generation });

const pushOps = async (agent: Agent, operations: unknown[]) => (await agent.post('/api/sync/push').send({ operations }).expect(200)).body;
const pull = async (agent: Agent, cursor: number) => (await agent.get(`/api/sync/pull?cursor=${cursor}`).expect(200)).body;

describe('bootstrap', () => {
  it('returns the catalogue with history, the user, generation, cursor and paged logs', async () => {
    const { pushups, alice } = await setup();
    for (let i = 1; i <= 5; i++) await logReps(alice.agent, pushups.id, i).expect(201);
    const boot = (await alice.agent.get('/api/sync/bootstrap').expect(200)).body;
    expect(boot.user).toMatchObject({ id: alice.user.id, username: 'alice' });
    expect(boot.user.passwordHash).toBeUndefined();
    expect(boot.generation).toBe(0);
    expect(boot.cursor).toBeGreaterThan(0);
    expect(boot.logCount).toBe(5);
    expect(boot.exercises).toHaveLength(2);
    expect(boot.exercises[0].statusHistory[0]).toMatchObject({ status: 'ACTIVE' });
    expect(boot.exercises[0].targetHistory[0]).toMatchObject({ dailyTarget: 20 });
    expect(boot.snapshots).toEqual([{ exerciseId: pushups.id, date: today(), target: 20 }]);

    const p1 = (await alice.agent.get('/api/sync/logs?limit=2').expect(200)).body;
    const p2 = (await alice.agent.get(`/api/sync/logs?limit=2&after=${p1.next}`).expect(200)).body;
    const p3 = (await alice.agent.get(`/api/sync/logs?limit=2&after=${p2.next}`).expect(200)).body;
    expect([...p1.items, ...p2.items, ...p3.items].map((l: { reps: number }) => l.reps).sort()).toEqual([1, 2, 3, 4, 5]);
    expect(p3.next).toBeNull();
    expect(p1.items[0]).toMatchObject({ version: 1, entryType: 'NORMAL' });
  });

  it('is for regular users only and requires a session', async () => {
    const admin = await adminAgent();
    await admin.get('/api/sync/bootstrap').expect(403);
    await request(app).get('/api/sync/bootstrap').expect(401);
  });
});

describe('push: idempotency', () => {
  it('a replayed operation (lost response) is applied once and returns the first result', async () => {
    const { pushups, alice } = await setup();
    const op = createOp(pushups.id, 12, { note: 'morning' });
    const first = await pushOps(alice.agent, [op]);
    expect(first.results[0]).toMatchObject({ status: 'applied', log: { id: op.entityId, reps: 12, version: 1 } });
    // The client never saw the response and sends the same operation again.
    const again = await pushOps(alice.agent, [op]);
    expect(again.results[0]).toMatchObject({ status: 'applied', duplicate: true, log: { id: op.entityId } });
    expect(await prisma.repLog.count({ where: { userId: alice.user.id } })).toBe(1);
  });

  it('concurrent copies of one operation create exactly one log', async () => {
    const { pushups, alice } = await setup();
    const op = createOp(pushups.id, 7);
    const second = await secondDevice('alice');
    const all = await Promise.all([
      alice.agent.post('/api/sync/push').send({ operations: [op] }),
      second.post('/api/sync/push').send({ operations: [op] }),
      alice.agent.post('/api/sync/push').send({ operations: [op] }),
      second.post('/api/sync/push').send({ operations: [op] }),
    ]);
    for (const r of all) expect(r.body.results[0]).toMatchObject({ status: 'applied', log: { id: op.entityId } });
    expect(await prisma.repLog.count({ where: { userId: alice.user.id } })).toBe(1);
    expect(await prisma.syncOperation.count({ where: { userId: alice.user.id } })).toBe(1);
  });

  it('replayed edits and deletes are not applied twice', async () => {
    const { pushups, alice } = await setup();
    const c = createOp(pushups.id, 10);
    const u = updateOp(c.entityId, 1, { reps: 15 });
    await pushOps(alice.agent, [c, u]);
    const replay = await pushOps(alice.agent, [u]);
    expect(replay.results[0]).toMatchObject({ status: 'applied', duplicate: true });
    const log = await prisma.repLog.findUniqueOrThrow({ where: { id: c.entityId } });
    expect(log).toMatchObject({ reps: 15, version: 2 });
    const d = deleteOp(c.entityId, 2);
    await pushOps(alice.agent, [d]);
    expect((await pushOps(alice.agent, [d])).results[0]).toMatchObject({ status: 'applied', duplicate: true });
    expect(await prisma.repLog.count()).toBe(0);
  });

  it('one bad operation does not block the others in the batch', async () => {
    const { pushups, alice } = await setup();
    const good1 = createOp(pushups.id, 5);
    const bad = createOp(pushups.id, -3);
    const unavailable = createOp('no-such-exercise', 5);
    const good2 = createOp(pushups.id, 6);
    const { results } = await pushOps(alice.agent, [good1, bad, unavailable, good2]);
    expect(results.map((r: { status: string }) => r.status)).toEqual(['applied', 'rejected', 'rejected', 'applied']);
    expect(results[1].code).toBe('VALIDATION_ERROR');
    expect(results[2].code).toBe('EXERCISE_UNAVAILABLE');
    expect(await prisma.repLog.count()).toBe(2);
    // A rejected operation is remembered: replaying it gives the same answer.
    expect((await pushOps(alice.agent, [unavailable])).results[0]).toMatchObject({ status: 'rejected', code: 'EXERCISE_UNAVAILABLE', duplicate: true });
  });

  it('never takes the owner from the client', async () => {
    const { pushups, alice } = await setup();
    const bob = await userAgent('bob');
    const op = { ...createOp(pushups.id, 5), userId: bob.user.id };
    const { results } = await pushOps(alice.agent, [op]);
    expect(results[0]).toMatchObject({ status: 'rejected', code: 'VALIDATION_ERROR' });
    expect(await prisma.repLog.count()).toBe(0);
    const payloadOwner = createOp(pushups.id, 5, { userId: bob.user.id });
    expect((await pushOps(alice.agent, [payloadOwner])).results[0]).toMatchObject({ status: 'rejected' });
  });

  it('cannot read, edit or delete another user’s log through sync', async () => {
    const { pushups, alice } = await setup();
    const bob = await userAgent('bob');
    const bobs = (await logReps(bob.agent, pushups.id, 9).expect(201)).body.log;
    const upd = await pushOps(alice.agent, [updateOp(bobs.id, 1, { reps: 1 })]);
    expect(upd.results[0]).toMatchObject({ status: 'conflict', code: 'DELETED_ON_SERVER', log: null });
    const del = await pushOps(alice.agent, [deleteOp(bobs.id, 1)]);
    expect(del.results[0]).toMatchObject({ status: 'applied', log: null });
    expect(await prisma.repLog.findUniqueOrThrow({ where: { id: bobs.id } })).toMatchObject({ reps: 9 });
    // Reusing bob's log id for a new entry is refused, not merged.
    const steal = { ...createOp(pushups.id, 1), entityId: bobs.id };
    expect((await pushOps(alice.agent, [steal])).results[0]).toMatchObject({ status: 'rejected' });
    expect(await prisma.repLog.count({ where: { userId: alice.user.id } })).toBe(0);
  });

  it('rejects oversized batches as a whole', async () => {
    const { pushups, alice } = await setup();
    const ops = Array.from({ length: 51 }, () => createOp(pushups.id, 1));
    await alice.agent.post('/api/sync/push').send({ operations: ops }).expect(400);
  });
});

describe('push: conflicts', () => {
  it('an edit based on an old version is reported, not applied', async () => {
    const { pushups, alice } = await setup();
    const phone = await secondDevice('alice');
    const c = createOp(pushups.id, 10);
    await pushOps(alice.agent, [c]);
    // The phone edits first...
    await pushOps(phone, [updateOp(c.entityId, 1, { reps: 11 })]);
    // ...then the laptop, offline since version 1, syncs its own edit.
    const { results } = await pushOps(alice.agent, [updateOp(c.entityId, 1, { reps: 99 })]);
    expect(results[0]).toMatchObject({ status: 'conflict', code: 'VERSION_MISMATCH', log: { reps: 11, version: 2 } });
    expect(await prisma.repLog.findUniqueOrThrow({ where: { id: c.entityId } })).toMatchObject({ reps: 11, version: 2 });
    // Resolving "keep mine" = a new operation based on the version now known.
    const keepMine = await pushOps(alice.agent, [updateOp(c.entityId, 2, { reps: 99 })]);
    expect(keepMine.results[0]).toMatchObject({ status: 'applied', log: { reps: 99, version: 3 } });
  });

  it('an edit of a log deleted on another device is a conflict; a delete of a deleted log is fine', async () => {
    const { pushups, alice } = await setup();
    const phone = await secondDevice('alice');
    const c = createOp(pushups.id, 10);
    await pushOps(alice.agent, [c]);
    await pushOps(phone, [deleteOp(c.entityId, 1)]);
    expect((await pushOps(alice.agent, [updateOp(c.entityId, 1, { reps: 2 })])).results[0]).toMatchObject({
      status: 'conflict',
      code: 'DELETED_ON_SERVER',
    });
    expect((await pushOps(alice.agent, [deleteOp(c.entityId, 1)])).results[0]).toMatchObject({ status: 'applied' });
    expect(await prisma.repLog.count()).toBe(0);
  });

  it('a delete of a log edited elsewhere is a conflict', async () => {
    const { pushups, alice } = await setup();
    const phone = await secondDevice('alice');
    const c = createOp(pushups.id, 10);
    await pushOps(alice.agent, [c]);
    await pushOps(phone, [updateOp(c.entityId, 1, { note: 'edited on phone' })]);
    expect((await pushOps(alice.agent, [deleteOp(c.entityId, 1)])).results[0]).toMatchObject({ status: 'conflict', code: 'VERSION_MISMATCH' });
    expect(await prisma.repLog.count()).toBe(1);
  });

  it('two devices adding entries for the same exercise and day keep both (no merging)', async () => {
    const { pushups, alice } = await setup();
    const phone = await secondDevice('alice');
    await pushOps(alice.agent, [createOp(pushups.id, 10)]);
    await pushOps(phone, [createOp(pushups.id, 10)]);
    expect(await prisma.repLog.count({ where: { userId: alice.user.id, exerciseId: pushups.id, date: today() } })).toBe(2);
  });

  it('REST edits bump the version too', async () => {
    const { pushups, alice } = await setup();
    const log = (await logReps(alice.agent, pushups.id, 3).expect(201)).body.log;
    expect(log.version).toBe(1);
    const edited = (await alice.agent.patch(`/api/logs/${log.id}`).send({ reps: 4 }).expect(200)).body.log;
    expect(edited.version).toBe(2);
  });
});

describe('offline backdated entries', () => {
  it('apply the same rules as online: range, availability, the target of that day', async () => {
    const { admin, pushups, squats, alice } = await setup();
    await admin.patch(`/api/admin/exercises/${pushups.id}`).send({ dailyTarget: 50 }).expect(200);
    const { results } = await pushOps(alice.agent, [
      createOp(pushups.id, 20, { date: ago(3) }),
      createOp(pushups.id, 1, { date: addDays(today(), 1) }),
      createOp(pushups.id, 1, { date: ago(11) }),
    ]);
    expect(results.map((r: { status: string; code?: string }) => r.code ?? r.status)).toEqual(['applied', 'DATE_IN_FUTURE', 'DATE_BEFORE_ACCOUNT']);
    expect(results[0].log).toMatchObject({ date: ago(3), entryType: 'BACKDATED' });
    // The target in force 3 days ago was 20 (the change to 50 is from today).
    expect(await prisma.dailyExerciseTarget.findFirst({ where: { userId: alice.user.id, date: ago(3) } })).toMatchObject({ target: 20 });

    // Squats withdrawn today: still loggable for earlier days, not for today.
    await admin.patch(`/api/admin/exercises/${squats.id}`).send({ status: 'INACTIVE' }).expect(200);
    const r2 = await pushOps(alice.agent, [createOp(squats.id, 5, { date: ago(2) }), createOp(squats.id, 5)]);
    expect(r2.results.map((r: { status: string; code?: string }) => r.code ?? r.status)).toEqual(['applied', 'EXERCISE_UNAVAILABLE']);
  });

  it('an entry made offline on its workout day stays NORMAL when it syncs the next day', async () => {
    const { pushups, alice } = await setup();
    const { results } = await pushOps(alice.agent, [
      createOp(pushups.id, 5, { date: ago(1), enteredOn: ago(1) }),
      createOp(pushups.id, 5, { date: ago(2), enteredOn: ago(1) }),
      // A device clock in the future cannot make a past entry NORMAL.
      createOp(pushups.id, 5, { date: ago(2), enteredOn: addDays(today(), 5) }),
    ]);
    expect(results.map((r: { log: { entryType: string } }) => r.log.entryType)).toEqual(['NORMAL', 'BACKDATED', 'BACKDATED']);
  });
});

describe('pull', () => {
  it('delivers other devices’ adds, edits and deletes in server order, scoped to the user', async () => {
    const { pushups, alice } = await setup();
    const bob = await userAgent('bob');
    const boot = (await alice.agent.get('/api/sync/bootstrap').expect(200)).body;
    const phone = await secondDevice('alice');
    const a = createOp(pushups.id, 10);
    const b = createOp(pushups.id, 20);
    await pushOps(phone, [a, b, updateOp(a.entityId, 1, { reps: 11 }), deleteOp(b.entityId, 1)]);
    await logReps(bob.agent, pushups.id, 99).expect(201);

    const res = await pull(alice.agent, boot.cursor);
    expect(res.logs).toEqual([expect.objectContaining({ id: a.entityId, reps: 11, version: 2 })]);
    expect(res.deletedLogIds).toEqual([b.entityId]);
    expect(res.snapshots).toEqual([{ exerciseId: pushups.id, date: today(), target: 20 }]);
    expect(res.hasMore).toBe(false);
    // Nothing new: an empty page with the same cursor.
    const again = await pull(alice.agent, res.cursor);
    expect(again).toMatchObject({ cursor: res.cursor, logs: [], deletedLogIds: [], exercises: [] });
  });

  it('pages through many changes', async () => {
    const { pushups, alice } = await setup();
    const boot = (await alice.agent.get('/api/sync/bootstrap').expect(200)).body;
    await pushOps(alice.agent, Array.from({ length: 30 }, () => createOp(pushups.id, 1)));
    let cursor = boot.cursor;
    const seen = new Set<string>();
    for (let i = 0; i < 10; i++) {
      const page = (await alice.agent.get(`/api/sync/pull?cursor=${cursor}&limit=7`).expect(200)).body;
      page.logs.forEach((l: { id: string }) => seen.add(l.id));
      cursor = page.cursor;
      if (!page.hasMore) break;
    }
    expect(seen.size).toBe(30);
  });

  it('delivers admin catalogue changes: new, retargeted, withdrawn and deleted exercises', async () => {
    const { admin, pushups, squats, alice } = await setup();
    await logReps(alice.agent, pushups.id, 5).expect(201);
    const boot = (await alice.agent.get('/api/sync/bootstrap').expect(200)).body;
    const lunges = await createExercise(admin, { name: 'Lunges', dailyTarget: 15 });
    await admin.patch(`/api/admin/exercises/${pushups.id}`).send({ dailyTarget: 40 }).expect(200);
    await admin.patch(`/api/admin/exercises/${squats.id}`).send({ status: 'INACTIVE' }).expect(200);
    const temp = await createExercise(admin, { name: 'Temp', dailyTarget: 10 });
    await admin.delete(`/api/admin/exercises/${temp.id}`).expect(200);

    const res = await pull(alice.agent, boot.cursor);
    const byId = Object.fromEntries(res.exercises.map((e: { id: string }) => [e.id, e]));
    expect(byId[lunges.id]).toMatchObject({ name: 'Lunges', status: 'ACTIVE' });
    expect(byId[pushups.id].dailyTarget).toBe(40);
    expect(byId[pushups.id].targetHistory.map((h: { dailyTarget: number }) => h.dailyTarget)).toEqual([20, 40]);
    expect(byId[squats.id].statusHistory.map((h: { status: string }) => h.status)).toEqual(['ACTIVE', 'INACTIVE']);
    expect(res.deletedExerciseIds).toEqual([temp.id]);
    // Today's snapshot followed the new target; the client gets it with the exercise.
    expect(res.snapshots).toContainEqual({ exerciseId: pushups.id, date: today(), target: 40 });
  });

  it('asks for a fresh bootstrap after a reset or when the cursor is ahead of the server', async () => {
    const { pushups, alice } = await setup();
    await logReps(alice.agent, pushups.id, 5).expect(201);
    const boot = (await alice.agent.get('/api/sync/bootstrap').expect(200)).body;
    await alice.agent.post('/api/stats/reset').send({ confirm: 'RESET_ALL_STATISTICS' }).expect(200);
    expect(await pull(alice.agent, boot.cursor)).toMatchObject({ resync: true, reason: 'RESET' });
    expect(await pull(alice.agent, boot.cursor + 1000)).toMatchObject({ resync: true, reason: 'CURSOR_AHEAD' });
  });

  it('a profile change (timezone) reaches the other devices', async () => {
    const { alice } = await setup();
    const boot = (await alice.agent.get('/api/sync/bootstrap').expect(200)).body;
    await alice.agent.patch('/api/profile').send({ timezone: 'Asia/Riyadh' }).expect(200);
    const res = await pull(alice.agent, boot.cursor);
    expect(res.user.timezone).toBe('Asia/Riyadh');
    expect(res.cursor).toBeGreaterThan(boot.cursor);
  });
});

describe('reset generation', () => {
  it('operations queued before a reset cannot bring old data back', async () => {
    const { pushups, alice } = await setup();
    const phone = await secondDevice('alice');
    const c = createOp(pushups.id, 10);
    await pushOps(alice.agent, [c]);
    // Phone queued these offline at generation 0...
    const stale = [createOp(pushups.id, 33), updateOp(c.entityId, 1, { reps: 50 })];
    // ...then the laptop resets everything.
    const reset = (await alice.agent.post('/api/stats/reset').send({ confirm: 'RESET_ALL_STATISTICS' }).expect(200)).body;
    expect(reset).toMatchObject({ deletedLogs: 1, generation: 1 });

    const { results, generation } = await pushOps(phone, stale);
    expect(generation).toBe(1);
    expect(results.map((r: { code: string }) => r.code)).toEqual(['STALE_GENERATION', 'STALE_GENERATION']);
    expect(await prisma.repLog.count({ where: { userId: alice.user.id } })).toBe(0);
    // The user may keep an entry deliberately: a new operation at the current generation.
    const keep = await pushOps(phone, [createOp(pushups.id, 33, {}, 1)]);
    expect(keep.results[0].status).toBe('applied');
  });
});

describe('session problems are told apart', () => {
  it('deleted account, revoked session and expired session', async () => {
    const { admin, alice } = await setup();
    // Revoked: the password was reset by an admin.
    await admin.post(`/api/admin/users/${alice.user.id}/reset-password`).send({ newPassword: 'x', confirmPassword: 'x' }).expect(204);
    const revoked = await alice.agent.get('/api/sync/pull?cursor=0').expect(401);
    expect(revoked.body.error.code).toBe('SESSION_REVOKED');
    expect((await alice.agent.get('/api/auth/me').expect(200)).body).toEqual({ user: null, reason: 'SESSION_REVOKED' });

    const bob = await userAgent('bob');
    await admin.delete(`/api/admin/users/${bob.user.id}`).expect(200);
    const gone = await bob.agent.post('/api/sync/push').send({ operations: [createOp('x', 1)] }).expect(401);
    expect(gone.body.error.code).toBe('ACCOUNT_DELETED');
    expect((await bob.agent.get('/api/auth/me').expect(200)).body.reason).toBe('ACCOUNT_DELETED');
    // The queue can never re-create the account.
    expect(await prisma.user.count({ where: { username: 'bob' } })).toBe(0);

    const expired = await request(app).get('/api/sync/bootstrap').set('Cookie', 'wt_session=not-a-valid-token').expect(401);
    expect(expired.body.error.code).toBe('SESSION_EXPIRED');
    expect((await request(app).get('/api/auth/me').expect(200)).body).toEqual({ user: null, reason: null });
  });
});

describe('push: operations on one entry', () => {
  it('later operations on an entry wait when an earlier one was not applied', async () => {
    const { pushups, alice } = await setup();
    const bad = createOp(pushups.id, 5, { date: addDays(today(), 3) });
    const edit = updateOp(bad.entityId, 1, { reps: 6 });
    const other = createOp(pushups.id, 7);
    const { results } = await pushOps(alice.agent, [bad, edit, other]);
    expect(results.map((r: { status: string; code?: string }) => r.code ?? r.status)).toEqual(['DATE_IN_FUTURE', 'BLOCKED', 'applied']);
    // The blocked operation was not remembered: it can still be sent later.
    expect(await prisma.syncOperation.count({ where: { operationId: edit.operationId } })).toBe(0);
  });
});
