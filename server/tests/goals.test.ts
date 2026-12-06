import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { addDays, dayInTimezone } from '../src/lib/dates.js';
import { goalProgress, goalTotals } from '../src/lib/progress.js';
import { adminAgent, createExercise, logReps, prisma, request, resetDb, userAgent, uuid } from './helpers.js';

beforeEach(resetDb);

type Agent = ReturnType<typeof request.agent>;
const today = () => dayInTimezone('UTC');
const ago = (n: number) => addDays(today(), -n);
const DAY_MS = 86_400_000;
const strip = <T extends { entries: unknown }>({ entries: _e, ...g }: T) => g;

describe('daily goal arithmetic (shared by the server and the app)', () => {
  it('the app runs the very same file', () => {
    const server = readFileSync(new URL('../src/lib/progress.ts', import.meta.url), 'utf8');
    const client = readFileSync(new URL('../../client/src/lib/progress.ts', import.meta.url), 'utf8');
    expect(client).toBe(server);
  });

  it('test 1: extra time on one exercise never fills another (Plank 30 s, Jump Rope 30 s, 180 s of plank)', () => {
    const plank = goalProgress(30, [180]);
    const rope = goalProgress(30, []);
    expect(strip(plank)).toEqual({ required: 30, actual: 180, counted: 30, extra: 150, remaining: 0, completed: true, state: 'EXTRA' });
    expect(strip(rope)).toEqual({ required: 30, actual: 0, counted: 0, extra: 0, remaining: 30, completed: false, state: 'NOT_STARTED' });
    expect(goalTotals([plank, rope])).toEqual({ required: 60, actual: 180, counted: 30, extra: 150, remaining: 30, exercises: 2, completed: 1 });
  });

  it('test 2: 45 s and 20 s against 30 s each', () => {
    expect(goalTotals([goalProgress(30, [45]), goalProgress(30, [20])])).toEqual({
      required: 60,
      actual: 65,
      counted: 50,
      extra: 15,
      remaining: 10,
      exercises: 2,
      completed: 1,
    });
  });

  it('test 3: repetitions 20 + 10 + 5 against 20; the second and third entries are extra', () => {
    const g = goalProgress(20, [20, 10, 5]);
    expect(strip(g)).toMatchObject({ actual: 35, counted: 20, extra: 15, remaining: 0, completed: true, state: 'EXTRA' });
    expect(g.entries).toEqual([
      { counted: 20, extra: 0, extraEntry: false },
      { counted: 0, extra: 10, extraEntry: true },
      { counted: 0, extra: 5, extraEntry: true },
    ]);
  });

  it('test 4 and 5: sessions 60 + 90 against 60, then the first one deleted', () => {
    const g = goalProgress(60, [60, 90]);
    expect(strip(g)).toMatchObject({ actual: 150, counted: 60, extra: 90, completed: true });
    expect(g.entries[1]).toEqual({ counted: 0, extra: 90, extraEntry: true });
    const after = goalProgress(60, [90]);
    expect(strip(after)).toMatchObject({ actual: 90, counted: 60, extra: 30, remaining: 0, completed: true, state: 'EXTRA' });
    // The remaining session reached the goal itself: part of it counted, part extra, not an extra session.
    expect(after.entries[0]).toEqual({ counted: 60, extra: 30, extraEntry: false });
  });

  it('an entry that crosses the goal is split; the goal met exactly is Completed, not Extra', () => {
    expect(goalProgress(20, [15, 10]).entries).toEqual([
      { counted: 15, extra: 0, extraEntry: false },
      { counted: 5, extra: 5, extraEntry: false },
    ]);
    expect(goalProgress(20, [20]).state).toBe('COMPLETED');
    expect(goalProgress(20, [5]).state).toBe('IN_PROGRESS');
    expect(strip(goalProgress(0, [5]))).toMatchObject({ completed: false, extra: 0, remaining: 0 });
  });
});

async function setup() {
  const admin = await adminAgent();
  const timed = async (name: string, targetSeconds: number) =>
    (await admin
      .post('/api/admin/exercises')
      .send({ name, icon: 'timer', goalType: 'DURATION', targetSeconds, availableFrom: ago(10) })
      .expect(201)).body.exercise as { id: string };
  const plank = await timed('Plank', 30);
  const rope = await timed('Jump Rope', 30);
  const pushups = await createExercise(admin, { name: 'Push-ups', dailyTarget: 20, availableFrom: ago(10) });
  const since = { changedAt: new Date(Date.now() - 10 * DAY_MS) };
  await prisma.exerciseStatusHistory.updateMany({ data: since });
  await prisma.exerciseTargetHistory.updateMany({ data: since });
  const alice = await userAgent('alice');
  await prisma.user.update({ where: { id: alice.user.id }, data: { createdAt: new Date(Date.now() - 5 * DAY_MS) } });
  return { admin, plank, rope, pushups, alice };
}

/** A finished session of `seconds`; `n` orders sessions of the same day (higher started later). */
let clock = 0;
const session = (exerciseId: string, seconds: number, targetSeconds: number, extra: Record<string, unknown> = {}) => {
  const started = Date.now() - 6 * 3600_000 + clock++ * 60_000;
  return {
    id: uuid(),
    exerciseId,
    date: today(),
    targetSeconds,
    durationSeconds: seconds,
    startedAt: new Date(started).toISOString(),
    completedAt: new Date(started + seconds * 1000).toISOString(),
    ...extra,
  };
};
const record = async (agent: Agent, body: Record<string, unknown>) => (await agent.post('/api/sessions').send(body).expect(201)).body.session;
const dashboard = async (agent: Agent) => (await agent.get('/api/dashboard').expect(200)).body;
const byName = (d: { exercises: { name: string }[] }, name: string) => d.exercises.find((e) => e.name === name) as any;

describe('daily goals through the API', () => {
  it('test 1 and 2 on the dashboard: time totals per exercise, never mixed with repetitions', async () => {
    const { plank, rope, pushups, alice } = await setup();
    await record(alice.agent, session(plank.id, 180, 30));
    await logReps(alice.agent, pushups.id, 25).expect(201);
    let d = await dashboard(alice.agent);
    expect(d.summary.time).toEqual({ required: 60, actual: 180, counted: 30, extra: 150, remaining: 30, exercises: 2, completed: 1 });
    expect(d.summary.reps).toEqual({ required: 20, actual: 25, counted: 20, extra: 5, remaining: 0, exercises: 1, completed: 1 });
    expect(byName(d, 'Plank').goal).toMatchObject({ completed: true, state: 'EXTRA' });
    expect(byName(d, 'Jump Rope').goal).toMatchObject({ completed: false, state: 'NOT_STARTED', remaining: 30 });
    expect(d.summary.completedExercises).toBe(2);

    await prisma.durationSession.deleteMany({});
    await record(alice.agent, session(plank.id, 45, 30));
    await record(alice.agent, session(rope.id, 20, 30));
    d = await dashboard(alice.agent);
    expect(d.summary.time).toMatchObject({ required: 60, actual: 65, counted: 50, extra: 15, remaining: 10 });
  });

  it('test 3: extra repetitions are kept, marked per entry, and never change the goal', async () => {
    const { pushups, alice } = await setup();
    for (const reps of [20, 10, 5]) await logReps(alice.agent, pushups.id, reps).expect(201);
    const ex = byName(await dashboard(alice.agent), 'Push-ups');
    expect(ex.goal).toMatchObject({ required: 20, actual: 35, counted: 20, extra: 15, completed: true, state: 'EXTRA' });
    expect(ex.logs.map((l: any) => l.split.extraEntry)).toEqual([false, true, true]);
    expect(ex.dailyTarget).toBe(20);
    const logs = (await alice.agent.get('/api/logs').expect(200)).body.items;
    expect(logs).toHaveLength(3);
    expect(logs.map((l: any) => [l.reps, l.split.extraEntry])).toEqual([[5, true], [10, true], [20, false]]);
    const history = (await alice.agent.get('/api/stats/history').expect(200)).body.items;
    expect(history[0]).toMatchObject({ reps: 35, target: 20, completed: true, extra: 15 });
  });

  it('test 4 and 5: an extra session, then deleting the first one', async () => {
    const { admin, alice } = await setup();
    const plank60 = (await admin
      .post('/api/admin/exercises')
      .send({ name: 'Plank 60', icon: 'timer', goalType: 'DURATION', targetSeconds: 60, availableFrom: ago(10) })
      .expect(201)).body.exercise;
    await prisma.exerciseStatusHistory.updateMany({ data: { changedAt: new Date(Date.now() - 10 * DAY_MS) } });
    const first = await record(alice.agent, session(plank60.id, 60, 60));
    const second = await record(alice.agent, session(plank60.id, 90, 60));
    let ex = byName(await dashboard(alice.agent), 'Plank 60');
    expect(ex.goal).toMatchObject({ actual: 150, counted: 60, extra: 90, completed: true });
    expect(ex.sessions.map((x: any) => x.split)).toEqual([
      { counted: 60, extra: 0, extraEntry: false },
      { counted: 0, extra: 90, extraEntry: true },
    ]);
    const listed = (await alice.agent.get('/api/sessions').expect(200)).body.items;
    expect(listed.find((x: any) => x.id === second.id).split.extraEntry).toBe(true);
    let stats = (await alice.agent.get('/api/stats/timed').expect(200)).body.summary;
    expect(stats).toMatchObject({ totalSeconds: 150, countedSeconds: 60, extraSeconds: 90, extraSessions: 1, goalsAchieved: 1 });

    await alice.agent.delete(`/api/sessions/${first.id}`).expect(204);
    ex = byName(await dashboard(alice.agent), 'Plank 60');
    expect(ex.goal).toMatchObject({ actual: 90, counted: 60, extra: 30, completed: true });
    expect(ex.sessions[0].split).toEqual({ counted: 60, extra: 30, extraEntry: false });
    stats = (await alice.agent.get('/api/stats/timed').expect(200)).body.summary;
    expect(stats).toMatchObject({ totalSeconds: 90, countedSeconds: 60, extraSeconds: 30, extraSessions: 0, goalsAchieved: 1 });
  });

  it('backdated entries count on their workout day, against that day’s goal; later target changes do not rewrite it', async () => {
    const { admin, pushups, plank, alice } = await setup();
    await logReps(alice.agent, pushups.id, 15, { date: ago(2) }).expect(201);
    await logReps(alice.agent, pushups.id, 10, { date: ago(2) }).expect(201);
    await record(alice.agent, session(plank.id, 50, 30, { date: ago(2) }));
    // The goals change afterwards.
    await admin.patch(`/api/admin/exercises/${pushups.id}`).send({ dailyTarget: 40 }).expect(200);
    await admin.patch(`/api/admin/exercises/${plank.id}`).send({ targetSeconds: 90 }).expect(200);

    const history = (await alice.agent.get('/api/stats/history').expect(200)).body.items;
    expect(history.find((h: any) => h.date === ago(2))).toMatchObject({ reps: 25, target: 20, completed: true, extra: 5 });
    const logs = (await alice.agent.get('/api/logs').expect(200)).body.items;
    expect(logs.map((l: any) => l.split)).toEqual([
      { counted: 5, extra: 5, extraEntry: false },
      { counted: 15, extra: 0, extraEntry: false },
    ]);
    const stats = (await alice.agent.get('/api/stats/timed').expect(200)).body.summary;
    expect(stats).toMatchObject({ totalSeconds: 50, countedSeconds: 30, extraSeconds: 20, goalsAchieved: 1 });
    // Today follows the new goals, and nothing done on another day counts toward it.
    const d = await dashboard(alice.agent);
    expect(d.summary.reps).toMatchObject({ required: 40, actual: 0 });
    expect(byName(d, 'Plank').goal).toMatchObject({ required: 90, actual: 0 });
  });

  it('days follow the user’s time zone, not the server’s', async () => {
    const { pushups } = await setup();
    const tz = 'Pacific/Kiritimati'; // UTC+14: often already "tomorrow" in UTC terms
    const kiri = await userAgent('kiri', tz);
    await prisma.user.update({ where: { id: kiri.user.id }, data: { createdAt: new Date(Date.now() - 5 * DAY_MS) } });
    await logReps(kiri.agent, pushups.id, 30).expect(201);
    const d = await dashboard(kiri.agent);
    expect(d.date).toBe(dayInTimezone(tz));
    expect(d.summary.reps).toMatchObject({ actual: 30, counted: 20, extra: 10 });
  });
});
