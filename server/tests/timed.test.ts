import { beforeEach, describe, expect, it } from 'vitest';
import { addDays, dayInTimezone } from '../src/lib/dates.js';
import { adminAgent, createExercise, logReps, prisma, request, resetDb, userAgent, uuid } from './helpers.js';

beforeEach(resetDb);

type Agent = ReturnType<typeof request.agent>;
const today = () => dayInTimezone('UTC');
const ago = (n: number) => addDays(today(), -n);
const DAY_MS = 86_400_000;

async function setup() {
  const admin = await adminAgent();
  const plank = (await admin
    .post('/api/admin/exercises')
    .send({ name: 'Plank', icon: 'timer', goalType: 'DURATION', targetSeconds: 120, availableFrom: ago(10) })
    .expect(201)).body.exercise;
  const pushups = await createExercise(admin, { name: 'Push-ups', dailyTarget: 20, availableFrom: ago(10) });
  const since = { changedAt: new Date(Date.now() - 10 * DAY_MS) };
  await prisma.exerciseStatusHistory.updateMany({ data: since });
  await prisma.exerciseTargetHistory.updateMany({ data: since });
  const alice = await userAgent('alice');
  await prisma.user.update({ where: { id: alice.user.id }, data: { createdAt: new Date(Date.now() - 5 * DAY_MS) } });
  return { admin, plank, pushups, alice };
}

/** A finished session that lasted `seconds`, started `endedAgoMs + seconds` ago. */
const session = (exerciseId: string, seconds: number, extra: Record<string, unknown> = {}) => {
  const completed = Date.now() - 1000;
  return {
    id: uuid(),
    exerciseId,
    date: today(),
    targetSeconds: 120,
    durationSeconds: seconds,
    startedAt: new Date(completed - seconds * 1000).toISOString(),
    completedAt: new Date(completed).toISOString(),
    ...extra,
  };
};
const record = (agent: Agent, body: Record<string, unknown>) => agent.post('/api/sessions').send(body);

describe('goal type in the admin form', () => {
  it('creates a timed exercise; seconds are stored, never repetitions (B1)', async () => {
    const { admin, plank } = await setup();
    expect(plank).toMatchObject({ goalType: 'DURATION', targetSeconds: 120 });
    const row = await prisma.exercise.findUniqueOrThrow({ where: { id: plank.id } });
    expect(row).toMatchObject({ goalType: 'DURATION', targetSeconds: 120 });
    const detail = (await admin.get(`/api/admin/exercises/${plank.id}`).expect(200)).body;
    expect(detail.exercise.targetHistory[0]).toMatchObject({ goalType: 'DURATION', targetSeconds: 120 });
  });

  it('validates the duration and the repetitions for each type (B2)', async () => {
    const admin = await adminAgent();
    const base = { icon: 'timer', goalType: 'DURATION' };
    for (const targetSeconds of [undefined, 0, -5, 1.5, 86_401, '60', null]) {
      const res = await admin.post('/api/admin/exercises').send({ ...base, name: `D${String(targetSeconds)}`, targetSeconds }).expect(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
    await admin.post('/api/admin/exercises').send({ ...base, name: 'Max', targetSeconds: 86_400 }).expect(201);
    // Repetition goals are unchanged: required, whole, positive.
    await admin.post('/api/admin/exercises').send({ name: 'R1', goalType: 'REPS' }).expect(400);
    await admin.post('/api/admin/exercises').send({ name: 'R2', dailyTarget: 2.5 }).expect(400);
    await admin.post('/api/admin/exercises').send({ name: 'R3', dailyTarget: 0 }).expect(400);
    await admin.post('/api/admin/exercises').send({ name: 'R4', goalType: 'SPEED', dailyTarget: 5 }).expect(400);
    // Old clients (no goalType) still create repetition exercises.
    const old = (await admin.post('/api/admin/exercises').send({ name: 'Old', dailyTarget: 15 }).expect(201)).body.exercise;
    expect(old).toMatchObject({ goalType: 'REPS', dailyTarget: 15, targetSeconds: null });
  });

  it('switching type keeps both values, records the change and never rewrites past days (B3)', async () => {
    const { admin, pushups, alice } = await setup();
    await logReps(alice.agent, pushups.id, 25, { date: ago(1) }).expect(201);
    const sw = await admin.patch(`/api/admin/exercises/${pushups.id}`).send({ goalType: 'DURATION' }).expect(400);
    expect(sw.body.error.details[0].path).toBe('targetSeconds');
    await admin.patch(`/api/admin/exercises/${pushups.id}`).send({ goalType: 'DURATION', targetSeconds: 90 }).expect(200);
    let row = await prisma.exercise.findUniqueOrThrow({ where: { id: pushups.id } });
    expect(row).toMatchObject({ goalType: 'DURATION', targetSeconds: 90, dailyTarget: 20 });

    // Yesterday stays a repetition day with its 20-rep goal and the logged reps.
    const day = (await alice.agent.get(`/api/stats/history?date=${ago(1)}`).expect(200)).body;
    expect(JSON.stringify(day)).toContain('"reps":25');
    expect(await prisma.repLog.count()).toBe(1);

    // Back to repetitions: the old rep goal returns; the duration is kept for later.
    await admin.patch(`/api/admin/exercises/${pushups.id}`).send({ goalType: 'REPS' }).expect(200);
    row = await prisma.exercise.findUniqueOrThrow({ where: { id: pushups.id } });
    expect(row).toMatchObject({ goalType: 'REPS', dailyTarget: 20, targetSeconds: 90 });
    const hist = await prisma.exerciseTargetHistory.findMany({ where: { exerciseId: pushups.id }, orderBy: { changedAt: 'asc' } });
    expect(hist.map((h) => h.goalType)).toEqual(['REPS', 'DURATION', 'REPS']);

    // A change of the duration value alone is recorded; editing only the name is not a goal change.
    await admin.patch(`/api/admin/exercises/${pushups.id}`).send({ name: 'Push-ups 2' }).expect(200);
    expect(await prisma.exerciseTargetHistory.count({ where: { exerciseId: pushups.id } })).toBe(3);
  });

  it('existing exercises default to repetitions and keep working (B4)', async () => {
    const { pushups, alice } = await setup();
    expect((await prisma.exercise.findUniqueOrThrow({ where: { id: pushups.id } })).goalType).toBe('REPS');
    await logReps(alice.agent, pushups.id, 30).expect(201);
    const dash = (await alice.agent.get('/api/dashboard').expect(200)).body;
    const item = dash.exercises.find((e: { id: string }) => e.id === pushups.id);
    expect(item).toMatchObject({ goalType: 'REPS', completed: 30, dailyTarget: 20, status: 'COMPLETED' });
  });
});

describe('timed sessions', () => {
  it('stores target, actual, extra and achieved; repetitions cannot be logged for a timed exercise (B5)', async () => {
    const { plank, alice } = await setup();
    const body = session(plank.id, 150);
    const res = await record(alice.agent, body).expect(201);
    expect(res.body.session).toMatchObject({
      id: body.id,
      exerciseId: plank.id,
      date: today(),
      targetSeconds: 120,
      durationSeconds: 150,
      extraSeconds: 30,
      goalAchieved: true,
      entryType: 'NORMAL',
    });
    const reps = await logReps(alice.agent, plank.id, 10).expect(400);
    expect(reps.body.error.code).toBe('GOAL_TYPE_MISMATCH');
    expect(await prisma.repLog.count()).toBe(0);
    // The rep form's exercise list leaves timed exercises out.
    const form = (await alice.agent.get(`/api/logs/exercises?date=${today()}`).expect(200)).body;
    expect(form.exercises.map((e: { name: string }) => e.name)).toEqual(['Push-ups']);
  });

  it('finishing early is allowed and is not an achieved goal (B6)', async () => {
    const { plank, alice } = await setup();
    const res = await record(alice.agent, session(plank.id, 45)).expect(201);
    expect(res.body.session).toMatchObject({ durationSeconds: 45, extraSeconds: 0, goalAchieved: false });
    const dash = (await alice.agent.get('/api/dashboard').expect(200)).body;
    const item = dash.exercises.find((e: { id: string }) => e.id === plank.id);
    expect(item).toMatchObject({ goalType: 'DURATION', targetSeconds: 120, status: 'IN_PROGRESS', bestSeconds: 45, secondsDone: 45 });
    expect(item.progress).toBe(38);
  });

  it('the same session sent twice is stored once (double Finish, retry) (B7)', async () => {
    const { plank, alice } = await setup();
    const body = session(plank.id, 130);
    const [a, b] = await Promise.all([record(alice.agent, body), record(alice.agent, body)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    await record(alice.agent, body).expect(200);
    expect(await prisma.durationSession.count()).toBe(1);
    // Another account cannot reuse (or learn about) the id.
    const bob = await userAgent('bob');
    const taken = await record(bob.agent, body).expect(409);
    expect(taken.body.error.code).toBe('ID_TAKEN');
    expect(JSON.stringify(taken.body)).not.toContain('130');
  });

  it('rejects impossible sessions (B8)', async () => {
    const { plank, pushups, alice } = await setup();
    const now = Date.now();
    const bad = [
      { durationSeconds: 0 },
      { durationSeconds: -1 },
      { durationSeconds: 86_401 },
      { durationSeconds: 10.5 },
      { startedAt: new Date(now).toISOString(), completedAt: new Date(now - 5000).toISOString() },
      { durationSeconds: 600 }, // longer than start→finish (150 s)
      { date: addDays(today(), 1) },
      { date: ago(30) }, // before the account existed
      { startedAt: 'yesterday' },
      { userId: alice.user.id },
    ];
    for (const extra of bad) await record(alice.agent, { ...session(plank.id, 150), ...extra }).expect(400);
    await record(alice.agent, session('doesnotexist', 150)).expect(400);
    await record(alice.agent, { ...session(plank.id, 150), id: 'not-a-uuid' }).expect(400);
    await request.agent((await import('./helpers.js')).app).post('/api/sessions').send(session(plank.id, 150)).expect(401);
    expect(await prisma.durationSession.count()).toBe(0);
    // A rep exercise still accepts a session only if it was timed that day: it was not.
    await record(alice.agent, session(pushups.id, 150)).expect(400);
  });

  it('freezes the goal: a later admin change does not rewrite the session (B9)', async () => {
    const { admin, plank, alice } = await setup();
    await record(alice.agent, session(plank.id, 100)).expect(201);
    await admin.patch(`/api/admin/exercises/${plank.id}`).send({ targetSeconds: 60 }).expect(200);
    const stored = await prisma.durationSession.findFirstOrThrow();
    expect(stored).toMatchObject({ targetSeconds: 120, goalAchieved: false });
    // A session started under either goal that day keeps its own goal; an unknown goal falls back to today's.
    const second = await record(alice.agent, session(plank.id, 70, { targetSeconds: 60 })).expect(201);
    expect(second.body.session).toMatchObject({ targetSeconds: 60, goalAchieved: true, extraSeconds: 10 });
    const forged = await record(alice.agent, session(plank.id, 70, { targetSeconds: 5 })).expect(201);
    expect(forged.body.session.targetSeconds).toBe(60);
  });

  it('a backdated session is labelled and counted on its own day (B10)', async () => {
    const { plank, alice } = await setup();
    const res = await record(alice.agent, session(plank.id, 125, { date: ago(2) })).expect(201);
    expect(res.body.session).toMatchObject({ date: ago(2), entryType: 'BACKDATED', goalAchieved: true });
    const dash = (await alice.agent.get('/api/dashboard').expect(200)).body;
    expect(dash.summary.secondsToday).toBe(0);
  });

  it('a user sees and deletes only their own sessions (B11)', async () => {
    const { plank, alice } = await setup();
    const bob = await userAgent('bob');
    await prisma.user.update({ where: { id: bob.user.id }, data: { createdAt: new Date(Date.now() - 5 * DAY_MS) } });
    const mine = (await record(alice.agent, session(plank.id, 125)).expect(201)).body.session;
    await record(bob.agent, session(plank.id, 30)).expect(201);
    const list = (await alice.agent.get('/api/sessions').expect(200)).body;
    expect(list.total).toBe(1);
    expect(list.items[0]).toMatchObject({ id: mine.id, exerciseName: 'Plank', icon: 'timer' });
    await bob.agent.delete(`/api/sessions/${mine.id}`).expect(404);
    await alice.agent.delete(`/api/sessions/${mine.id}`).expect(204);
    await alice.agent.delete(`/api/sessions/${mine.id}`).expect(404);
    expect(await prisma.durationSession.count()).toBe(1);
  });
});

describe('timed statistics', () => {
  it('reports total, average, best, achieved, extra and a daily series, apart from repetitions (B12)', async () => {
    const { plank, pushups, alice } = await setup();
    await record(alice.agent, session(plank.id, 150)).expect(201); // +30
    await record(alice.agent, session(plank.id, 60)).expect(201);
    await record(alice.agent, session(plank.id, 200, { date: ago(1) })).expect(201); // +80
    await logReps(alice.agent, pushups.id, 20).expect(201);

    const t = (await alice.agent.get('/api/stats/timed?range=7d').expect(200)).body;
    expect(t.summary).toEqual({
      totalSeconds: 410,
      sessions: 3,
      // Goals are met per day and exercise: today 150 + 60 of 120 (the 60 s session started after the goal was
      // met, so it is an extra session), yesterday 200 of 120.
      goalsAchieved: 2,
      averageSeconds: 137,
      bestSeconds: 200,
      countedSeconds: 240,
      extraSeconds: 170,
      extraSessions: 1,
      todaySeconds: 210,
    });
    expect(t.exercises).toHaveLength(1);
    expect(t.exercises[0]).toMatchObject({ name: 'Plank', currentTargetSeconds: 120, sessions: 3, lastPracticed: today() });
    expect(t.days.at(-1)).toEqual({ date: today(), seconds: 210 });
    expect(t.days.at(-2)).toEqual({ date: ago(1), seconds: 200 });
    expect(t.totals).toEqual({ seconds: 410, activeDays: 2 });

    // Repetition statistics are unaffected by sessions.
    const s = (await alice.agent.get('/api/stats/summary').expect(200)).body;
    expect(s.totalReps).toBe(20);
    const dash = (await alice.agent.get('/api/dashboard').expect(200)).body;
    expect(dash.summary).toMatchObject({ repsToday: 20, secondsToday: 210, exercises: 2, completedExercises: 2, overallProgress: 100 });
  });

  it('dashboard progress mixes both kinds by share, matching the old formula without timed exercises (B13)', async () => {
    const { plank, pushups, alice } = await setup();
    await logReps(alice.agent, pushups.id, 10).expect(201); // 50 %
    await record(alice.agent, session(plank.id, 30)).expect(201); // 25 %
    const dash = (await alice.agent.get('/api/dashboard').expect(200)).body;
    expect(dash.summary.overallProgress).toBe(38);
    expect(dash.summary.completedExercises).toBe(0);
  });
});

describe('reset, account deletion and admin deletion', () => {
  it('reset removes the user’s sessions only (B14)', async () => {
    const { plank, alice } = await setup();
    const bob = await userAgent('bob');
    await prisma.user.update({ where: { id: bob.user.id }, data: { createdAt: new Date(Date.now() - 5 * DAY_MS) } });
    await record(alice.agent, session(plank.id, 125)).expect(201);
    await record(alice.agent, session(plank.id, 30, { date: ago(1) })).expect(201);
    await record(bob.agent, session(plank.id, 125)).expect(201);
    const res = await alice.agent.post('/api/stats/reset').send({ confirm: 'RESET_ALL_STATISTICS' }).expect(200);
    expect(res.body).toMatchObject({ deletedSessions: 2, generation: 1 });
    expect((await alice.agent.get('/api/stats/timed').expect(200)).body.summary.sessions).toBe(0);
    expect(await prisma.durationSession.count({ where: { userId: bob.user.id } })).toBe(1);
  });

  it('deleting the account removes its sessions; deleting an exercise with sessions archives it (B15)', async () => {
    const { admin, plank, alice } = await setup();
    await record(alice.agent, session(plank.id, 125)).expect(201);
    expect((await admin.delete(`/api/admin/exercises/${plank.id}`).expect(200)).body.result).toBe('archived');
    expect(await prisma.exercise.count({ where: { id: plank.id } })).toBe(1);
    const del = await admin.delete(`/api/admin/users/${alice.user.id}`).expect(200);
    expect(del.body.deleted).toMatchObject({ deletedSessions: 1 });
    expect(await prisma.durationSession.count()).toBe(0);
  });

  it('the admin list shows timed usage next to repetition usage', async () => {
    const { admin, plank, alice } = await setup();
    await record(alice.agent, session(plank.id, 125)).expect(201);
    const list = (await admin.get('/api/admin/exercises').expect(200)).body;
    const row = list.items.find((e: { id: string }) => e.id === plank.id);
    expect(row).toMatchObject({ goalType: 'DURATION', targetSeconds: 120, sessionCount: 1, totalSeconds: 125, logCount: 0 });
  });
});

describe('offline sync of sessions', () => {
  const createOp = (payload: Record<string, unknown>, generation = 0, entityId = uuid()) => ({
    operationId: uuid(),
    type: 'session.create',
    entityId,
    generation,
    payload,
  });
  const push = async (agent: Agent, operations: unknown[]) => (await agent.post('/api/sync/push').send({ operations }).expect(200)).body;

  it('bootstrap and pull carry sessions and the goal fields (C1)', async () => {
    const { plank, alice } = await setup();
    const boot = (await alice.agent.get('/api/sync/bootstrap').expect(200)).body;
    expect(boot.sessions).toEqual([]);
    const ex = boot.exercises.find((e: { id: string }) => e.id === plank.id);
    expect(ex).toMatchObject({ goalType: 'DURATION', targetSeconds: 120 });
    expect(ex.targetHistory[0]).toMatchObject({ goalType: 'DURATION', targetSeconds: 120 });

    // A session from another device appears in the pull; its deletion arrives as an id.
    const other = (await record(alice.agent, session(plank.id, 125)).expect(201)).body.session;
    let pull = (await alice.agent.get(`/api/sync/pull?cursor=${boot.cursor}`).expect(200)).body;
    expect(pull.sessions.map((s: { id: string }) => s.id)).toEqual([other.id]);
    await alice.agent.delete(`/api/sessions/${other.id}`).expect(204);
    pull = (await alice.agent.get(`/api/sync/pull?cursor=${pull.cursor}`).expect(200)).body;
    expect(pull.deletedSessionIds).toEqual([other.id]);
  });

  it('push stores an offline session once, however often it is replayed (C2)', async () => {
    const { plank, alice } = await setup();
    const { id, ...payload } = session(plank.id, 125, { date: ago(1) });
    const op = createOp({ ...payload, enteredOn: today() }, 0, id);
    const first = await push(alice.agent, [op]);
    expect(first.results[0]).toMatchObject({ status: 'applied', session: { id, entryType: 'BACKDATED', goalAchieved: true } });
    // Same operation (lost response) and same session under a new operation id (queue rebuilt): one row.
    const again = await push(alice.agent, [op, { ...op, operationId: uuid() }]);
    expect(again.results.every((r: { status: string }) => r.status === 'applied')).toBe(true);
    expect(await prisma.durationSession.count()).toBe(1);
    // Deleting through sync is idempotent too.
    const del = { operationId: uuid(), type: 'session.delete', entityId: id, generation: 0 };
    await push(alice.agent, [del]);
    const delAgain = await push(alice.agent, [{ ...del, operationId: uuid() }]);
    expect(delAgain.results[0].status).toBe('applied');
    expect(await prisma.durationSession.count()).toBe(0);
  });

  it('a session recorded before a reset never comes back after it (C3)', async () => {
    const { plank, alice } = await setup();
    const { id, ...payload } = session(plank.id, 125);
    // Device A finishes a session offline; device B resets meanwhile.
    await alice.agent.post('/api/stats/reset').send({ confirm: 'RESET_ALL_STATISTICS' }).expect(200);
    const res = await push(alice.agent, [createOp(payload, 0, id)]);
    expect(res.results[0]).toMatchObject({ status: 'conflict', code: 'STALE_GENERATION', log: null, generation: 1 });
    expect(await prisma.durationSession.count()).toBe(0);
    // Recorded after the reset (generation 1), it is kept.
    const ok = await push(alice.agent, [createOp(payload, 1, id)]);
    expect(ok.results[0].status).toBe('applied');
  });

  it('a session pushed after the session cookie expired is kept for the retry (C4)', async () => {
    const { plank, alice } = await setup();
    const { id, ...payload } = session(plank.id, 125);
    const anonymous = request.agent((await import('./helpers.js')).app);
    await anonymous.post('/api/sync/push').send({ operations: [createOp(payload, 0, id)] }).expect(401);
    expect(await prisma.durationSession.count()).toBe(0);
    // Signed in again (same user), the queued operation goes through.
    const res = await push(alice.agent, [createOp(payload, 0, id)]);
    expect(res.results[0].status).toBe('applied');
    // A different account replaying it cannot take it over.
    const bob = await userAgent('bob');
    const stolen = await push(bob.agent, [createOp(payload, 0, id)]);
    expect(stolen.results[0]).toMatchObject({ status: 'rejected', code: 'ID_TAKEN' });
  });

  it('a session for an exercise that switched to repetitions meanwhile is still kept (C5)', async () => {
    const { admin, plank, alice } = await setup();
    const { id, ...payload } = session(plank.id, 125);
    await admin.patch(`/api/admin/exercises/${plank.id}`).send({ goalType: 'REPS', dailyTarget: 10 }).expect(200);
    const res = await push(alice.agent, [createOp(payload, 0, id)]);
    expect(res.results[0]).toMatchObject({ status: 'applied', session: { targetSeconds: 120, goalAchieved: true } });
  });
});
