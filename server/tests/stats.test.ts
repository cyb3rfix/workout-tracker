import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays, dayInTimezone } from '../src/lib/dates.js';
import { adminAgent, createExercise, logReps, prisma, resetDb, userAgent } from './helpers.js';

beforeEach(resetDb);
afterEach(() => vi.useRealTimers());

/**
 * Hand-computed fixture (T = today, user timezone UTC):
 *
 *   day   Push-ups (target)       Squats (target)
 *   T-4   20  (20) goal ✓         25 (30) ✗
 *   T-3   –                       –
 *   T-2   10+5 = 15 (20) ✗        30 (25) goal ✓     ← squats target was 25 back then
 *   T-1   –                       –
 *   T     12 via API (20) ✗       –
 *
 *   total = 47 + 55 = 102, active days = 3, calendar days T-4..T = 5
 */
async function fixture() {
  const T = dayInTimezone('UTC');
  const admin = await adminAgent();
  const push = await createExercise(admin, { name: 'Push-ups', dailyTarget: 20, availableFrom: addDays(T, -10) });
  const squat = await createExercise(admin, { name: 'Squats', dailyTarget: 30, availableFrom: addDays(T, -10) });
  const { agent, user } = await userAgent('alice');

  const past = async (exerciseId: string, date: string, target: number, reps: number[]) => {
    await prisma.dailyExerciseTarget.create({ data: { userId: user.id, exerciseId, date, target } });
    for (const r of reps) await prisma.repLog.create({ data: { userId: user.id, exerciseId, date, reps: r } });
  };
  await past(push.id, addDays(T, -4), 20, [20]);
  await past(squat.id, addDays(T, -4), 30, [25]);
  await past(push.id, addDays(T, -2), 20, [10, 5]);
  await past(squat.id, addDays(T, -2), 25, [30]);
  await logReps(agent, push.id, 12).expect(201);

  return { T, admin, agent, user, push, squat };
}

describe('statistics', () => {
  it('computes the general summary', async () => {
    const { T, agent } = await fixture();
    const s = (await agent.get('/api/stats/summary').expect(200)).body;
    expect(s).toMatchObject({
      today: T,
      totalReps: 102,
      totalLogs: 6,
      exercisesPracticed: 2,
      activeDays: 3,
      calendarDays: 5,
      firstActiveDay: addDays(T, -4),
      lastActiveDay: T,
      dailyAverage: 20.4, // 102 / 5
      activeDayAverage: 34, // 102 / 3
      goalsCompleted: 2,
      currentStreak: 1,
      bestStreak: 1,
      bestDay: { date: addDays(T, -2), reps: 45 },
      todayReps: 12,
    });
    expect(typeof s.accountCreatedAt).toBe('string');
  });

  it('computes per-exercise history', async () => {
    const { T, agent } = await fixture();
    const items = (await agent.get('/api/stats/exercises').expect(200)).body.items;
    expect(items).toEqual([
      expect.objectContaining({
        name: 'Squats',
        totalReps: 55,
        daysPracticed: 2,
        averagePerDay: 27.5,
        lastPracticed: addDays(T, -2),
        goalsCompleted: 1,
        bestDay: 30,
      }),
      expect.objectContaining({
        name: 'Push-ups',
        totalReps: 47,
        daysPracticed: 3,
        averagePerDay: 15.7, // 47 / 3
        lastPracticed: T,
        goalsCompleted: 1,
        bestDay: 20,
      }),
    ]);
  });

  it('returns paginated daily activity, newest first', async () => {
    const { T, agent } = await fixture();
    const p1 = (await agent.get('/api/stats/history?page=1&pageSize=2').expect(200)).body;
    expect(p1).toMatchObject({ total: 5, totalPages: 3, page: 1 });
    expect(p1.items.map((i: { date: string; exerciseName: string; reps: number }) => [i.date, i.exerciseName, i.reps])).toEqual([
      [T, 'Push-ups', 12],
      [addDays(T, -2), 'Squats', 30],
    ]);
    const p3 = (await agent.get('/api/stats/history?page=3&pageSize=2').expect(200)).body;
    expect(p3.items).toHaveLength(1);
    const all = (await agent.get('/api/stats/history?pageSize=10').expect(200)).body.items;
    expect(all.reduce((s: number, i: { reps: number }) => s + i.reps, 0)).toBe(102);
    expect(all.find((i: { date: string; exerciseName: string }) => i.date === addDays(T, -2) && i.exerciseName === 'Push-ups')).toMatchObject(
      { reps: 15, logs: 2, target: 20, completed: false },
    );
  });

  it('builds a zero-filled timeline for charts', async () => {
    const { T, agent, push } = await fixture();
    const tl = (await agent.get('/api/stats/timeline?range=7d').expect(200)).body;
    expect(tl.from).toBe(addDays(T, -6));
    expect(tl.to).toBe(T);
    expect(tl.days).toHaveLength(7);
    expect(tl.days.map((d: { total: number }) => d.total)).toEqual([0, 0, 45, 0, 45, 0, 12]);
    expect(tl.days[6].byExercise[push.id]).toBe(12);
    expect(tl.totals).toMatchObject({ reps: 102, activeDays: 3, dailyAverage: 14.6, activeDayAverage: 34 });

    const all = (await agent.get('/api/stats/timeline?range=all').expect(200)).body;
    expect(all.from).toBe(addDays(T, -4));
    expect(all.days).toHaveLength(5);
    await agent.get('/api/stats/timeline?range=forever').expect(400);
  });

  it('returns empty statistics for a new user', async () => {
    const { agent } = await userAgent('newbie');
    const s = (await agent.get('/api/stats/summary').expect(200)).body;
    expect(s).toMatchObject({ totalReps: 0, activeDays: 0, dailyAverage: 0, exercisesPracticed: 0, firstActiveDay: null });
    expect((await agent.get('/api/stats/exercises').expect(200)).body.items).toEqual([]);
    expect((await agent.get('/api/stats/history').expect(200)).body).toMatchObject({ items: [], total: 0 });
  });

  it('applies a target change to today but never rewrites previous days', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-10T12:00:00Z') });
    const admin = await adminAgent();
    const ex = await createExercise(admin, { name: 'Push-ups', dailyTarget: 20 });
    const { agent } = await userAgent('bob');

    // Day 1: 20 reps against a target of 20, then the admin raises it to 25 the same day.
    await logReps(agent, ex.id, 20).expect(201);
    expect((await agent.get('/api/stats/summary').expect(200)).body.goalsCompleted).toBe(1);
    await admin.patch(`/api/admin/exercises/${ex.id}`).send({ dailyTarget: 25 }).expect(200);
    expect((await agent.get('/api/stats/summary').expect(200)).body.goalsCompleted).toBe(0);
    await logReps(agent, ex.id, 5).expect(201);
    expect((await agent.get('/api/stats/summary').expect(200)).body.goalsCompleted).toBe(1);

    // Day 2 (sessions expired overnight, so both sign in again): the target changes again;
    // day 1 keeps its target of 25.
    vi.setSystemTime(new Date('2026-06-11T12:00:00Z'));
    await admin.get('/api/admin/exercises').expect(401);
    await admin.post('/api/auth/login').send({ username: 'boss', password: 'Boss12345', portal: 'admin' }).expect(200);
    await agent.post('/api/auth/login').send({ username: 'bob', password: 'Passw0rd!' }).expect(200);
    await admin.patch(`/api/admin/exercises/${ex.id}`).send({ dailyTarget: 50 }).expect(200);
    await logReps(agent, ex.id, 30).expect(201);

    const history = (await agent.get('/api/stats/history').expect(200)).body.items;
    expect(history).toEqual([
      expect.objectContaining({ date: '2026-06-11', reps: 30, target: 50, completed: false }),
      expect.objectContaining({ date: '2026-06-10', reps: 25, target: 25, completed: true }),
    ]);
    expect(await prisma.dailyExerciseTarget.findMany({ orderBy: { date: 'asc' }, select: { date: true, target: true } })).toEqual([
      { date: '2026-06-10', target: 25 },
      { date: '2026-06-11', target: 50 },
    ]);

    // Day 2's dashboard shows a fresh day.
    const dash = (await agent.get('/api/dashboard').expect(200)).body;
    expect(dash.date).toBe('2026-06-11');
    expect(dash.exercises[0]).toMatchObject({ completed: 30, dailyTarget: 50, remaining: 20, progress: 60 });

    // And a counted streak across both days.
    const s = (await agent.get('/api/stats/summary').expect(200)).body;
    expect(s).toMatchObject({ totalReps: 55, activeDays: 2, calendarDays: 2, dailyAverage: 27.5, currentStreak: 2 });
  });
});
