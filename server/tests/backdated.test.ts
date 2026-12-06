import { beforeEach, describe, expect, it } from 'vitest';
import { addDays, dayInTimezone } from '../src/lib/dates.js';
import { adminAgent, createExercise, logReps, prisma, resetDb, userAgent } from './helpers.js';

beforeEach(resetDb);

const today = () => dayInTimezone('UTC');
const ago = (n: number) => addDays(today(), -n);
const DAY_MS = 86_400_000;

/** A user whose account is `days` old, plus exercises available for the whole period. */
async function setup(days = 10) {
  const admin = await adminAgent();
  const from = ago(days + 30);
  const pushups = await createExercise(admin, { name: 'Push-ups', dailyTarget: 20, availableFrom: from });
  const squats = await createExercise(admin, { name: 'Squats', dailyTarget: 30, availableFrom: from });
  // The exercises have existed (and been active) since `from`, not since this test started.
  const since = { changedAt: new Date(Date.now() - (days + 30) * DAY_MS) };
  await prisma.exerciseStatusHistory.updateMany({ data: since });
  await prisma.exerciseTargetHistory.updateMany({ data: since });
  const alice = await userAgent('alice');
  await prisma.user.update({ where: { id: alice.user.id }, data: { createdAt: new Date(Date.now() - days * DAY_MS) } });
  return { admin, pushups, squats, alice };
}

const summary = async (agent: Awaited<ReturnType<typeof userAgent>>['agent']) =>
  (await agent.get('/api/stats/summary').expect(200)).body;

describe('logging a workout for a previous day', () => {
  it('stores yesterday and 3 days ago on those days, marked BACKDATED, without touching today (cases 1, 2, 5)', async () => {
    const { pushups, alice } = await setup();
    const y = (await logReps(alice.agent, pushups.id, 12, { date: ago(1), note: 'park' }).expect(201)).body.log;
    const d3 = (await logReps(alice.agent, pushups.id, 18, { date: ago(3) }).expect(201)).body.log;
    expect(y).toMatchObject({ date: ago(1), reps: 12, note: 'park', entryType: 'BACKDATED', userId: alice.user.id });
    expect(d3).toMatchObject({ date: ago(3), entryType: 'BACKDATED' });
    // createdAt is the real entry time (audit), date is the workout day.
    expect(Date.now() - Date.parse(y.createdAt)).toBeLessThan(60_000);

    const dash = (await alice.agent.get('/api/dashboard').expect(200)).body;
    expect(dash.summary.repsToday).toBe(0);
    expect(dash.exercises.find((e: { id: string }) => e.id === pushups.id).completed).toBe(0);
    expect(dash.loggableFrom).toBe(ago(10));

    const s = await summary(alice.agent);
    expect(s).toMatchObject({ todayReps: 0, totalReps: 30, activeDays: 2, firstActiveDay: ago(3), lastActiveDay: ago(1) });
    // Daily average counts calendar days from the first active day to today: 30 reps / 4 days.
    expect(s.dailyAverage).toBe(7.5);

    // A log for today without a date is still a normal entry.
    expect((await logReps(alice.agent, pushups.id, 5).expect(201)).body.log).toMatchObject({ date: today(), entryType: 'NORMAL' });
    expect((await logReps(alice.agent, pushups.id, 5, { date: today() }).expect(201)).body.log.entryType).toBe('NORMAL');
    expect((await summary(alice.agent)).todayReps).toBe(10);
  });

  it('takes several exercises and several batches of one exercise on the same past day (cases 3, 4)', async () => {
    const { pushups, squats, alice } = await setup();
    const day = ago(2);
    await logReps(alice.agent, pushups.id, 10, { date: day }).expect(201);
    await logReps(alice.agent, pushups.id, 15, { date: day }).expect(201);
    await logReps(alice.agent, squats.id, 30, { date: day }).expect(201);

    const history = (await alice.agent.get('/api/stats/history').expect(200)).body.items;
    expect(history).toHaveLength(2);
    expect(history).toEqual(expect.arrayContaining([
      expect.objectContaining({ date: day, exerciseName: 'Push-ups', reps: 25, logs: 2, target: 20, completed: true }),
      expect.objectContaining({ date: day, exerciseName: 'Squats', reps: 30, logs: 1, target: 30, completed: true }),
    ]));
    expect((await alice.agent.get('/api/logs').expect(200)).body.items).toHaveLength(3);
  });

  it('replays the spec example: a week away, then every day filled in on return (cases 6, 7)', async () => {
    const { admin, pushups, squats, alice } = await setup(20);
    const pullups = await createExercise(admin, { name: 'Pull-ups', dailyTarget: 10, availableFrom: ago(40) });
    const plan: [number, string, number][] = [
      [5, pushups.id, 20], [5, squats.id, 30], [4, pushups.id, 15], [4, squats.id, 25],
      [3, pushups.id, 25], [2, pullups.id, 10], [1, pushups.id, 30],
    ];
    for (const [d, ex, reps] of plan) await logReps(alice.agent, ex, reps, { date: ago(d) }).expect(201);

    const s = await summary(alice.agent);
    expect(s).toMatchObject({ totalReps: 155, activeDays: 5, todayReps: 0, totalLogs: 7, currentStreak: 5, bestStreak: 5 });
    expect(s.dailyAverage).toBe(Math.round((155 / 6) * 10) / 10);

    const tl = (await alice.agent.get('/api/stats/timeline?range=7d').expect(200)).body;
    const byDate = Object.fromEntries(tl.days.map((d: { date: string; total: number }) => [d.date, d.total]));
    expect(byDate).toEqual({ [ago(6)]: 0, [ago(5)]: 50, [ago(4)]: 40, [ago(3)]: 25, [ago(2)]: 10, [ago(1)]: 30, [today()]: 0 });
    expect(tl.days.find((d: { date: string }) => d.date === ago(5)).byExercise).toEqual({ [pushups.id]: 20, [squats.id]: 30 });

    const logs = (await alice.agent.get('/api/logs?pageSize=100').expect(200)).body;
    expect(logs.items.map((l: { date: string }) => l.date)).toEqual([ago(1), ago(2), ago(3), ago(4), ago(4), ago(5), ago(5)]);
    expect(logs.items.every((l: { entryType: string }) => l.entryType === 'BACKDATED')).toBe(true);
    expect(logs.items[0]).toMatchObject({ exerciseName: 'Push-ups', reps: 30, icon: 'dumbbell' });
    expect(logs.items[0]).toHaveProperty('createdAt');

    const perExercise = (await alice.agent.get('/api/stats/exercises').expect(200)).body.items;
    expect(perExercise.find((e: { name: string }) => e.name === 'Push-ups')).toMatchObject({ totalReps: 90, daysPracticed: 4, lastPracticed: ago(1) });
  });

  it('rejects future days and days before the account was created (cases 8, 9)', async () => {
    const { pushups, alice } = await setup(3);
    let res = await logReps(alice.agent, pushups.id, 5, { date: addDays(today(), 1) }).expect(400);
    expect(res.body.error.code).toBe('DATE_IN_FUTURE');
    res = await logReps(alice.agent, pushups.id, 5, { date: ago(4) }).expect(400);
    expect(res.body.error.code).toBe('DATE_BEFORE_ACCOUNT');
    // The account's first day itself is allowed.
    await logReps(alice.agent, pushups.id, 5, { date: ago(3) }).expect(201);
    for (const date of ['2026-02-30', '05/12/2026', 'yesterday', '']) await logReps(alice.agent, pushups.id, 5, { date }).expect(400);
    expect(await prisma.repLog.count()).toBe(1);
  });

  it('uses the user timezone for "today", so no UTC shift lets a future day through (case 8)', async () => {
    const admin = await adminAgent();
    const ex = await createExercise(admin, { name: 'Squats', dailyTarget: 30, availableFrom: ago(10) });
    for (const tz of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
      const u = await userAgent(`tz${tz.length}`, tz);
      await prisma.user.update({ where: { id: u.user.id }, data: { createdAt: new Date(Date.now() - 5 * DAY_MS) } });
      const localToday = dayInTimezone(tz);
      await logReps(u.agent, ex.id, 1, { date: localToday }).expect(201);
      await logReps(u.agent, ex.id, 1, { date: addDays(localToday, -1) }).expect(201);
      expect((await logReps(u.agent, ex.id, 1, { date: addDays(localToday, 1) }).expect(400)).body.error.code).toBe('DATE_IN_FUTURE');
      const logs = await prisma.repLog.findMany({ where: { userId: u.user.id }, orderBy: { date: 'asc' } });
      expect(logs.map((l) => [l.date, l.entryType])).toEqual([[addDays(localToday, -1), 'BACKDATED'], [localToday, 'NORMAL']]);
    }
  });
});

describe('exercise availability on the chosen day (case 10)', () => {
  it('refuses an exercise not yet published that day, unknown ids, and one that was inactive then', async () => {
    const { admin, alice } = await setup();
    const late = await createExercise(admin, { name: 'Burpees', dailyTarget: 10, availableFrom: ago(2) });
    expect((await logReps(alice.agent, late.id, 5, { date: ago(3) }).expect(400)).body.error.code).toBe('EXERCISE_UNAVAILABLE');
    await logReps(alice.agent, late.id, 5, { date: ago(2) }).expect(201);
    expect((await logReps(alice.agent, 'does-not-exist', 5, { date: ago(1) }).expect(400)).body.error.code).toBe('EXERCISE_UNAVAILABLE');

    // Inactive from the start: never loggable, today or in the past.
    const off = await createExercise(admin, { name: 'Lunges', dailyTarget: 10, availableFrom: ago(20), status: 'INACTIVE' });
    await logReps(alice.agent, off.id, 5, { date: ago(1) }).expect(400);
    await logReps(alice.agent, off.id, 5).expect(400);
  });

  it('keeps an exercise loggable for the days it was active after it is deactivated or archived', async () => {
    const { admin, pushups, squats, alice } = await setup();
    // Push-ups were deactivated 3 days ago; Squats archived (deleted with logs) today.
    await admin.patch(`/api/admin/exercises/${pushups.id}`).send({ status: 'INACTIVE' }).expect(200);
    await prisma.exerciseStatusHistory.updateMany({ where: { exerciseId: pushups.id, status: 'INACTIVE' }, data: { changedAt: new Date(Date.now() - 3 * DAY_MS) } });
    await logReps(alice.agent, squats.id, 1, { date: ago(8) }).expect(201);
    expect((await admin.delete(`/api/admin/exercises/${squats.id}`).expect(200)).body.result).toBe('archived');

    await logReps(alice.agent, pushups.id, 10, { date: ago(4) }).expect(201); // still active then
    await logReps(alice.agent, pushups.id, 10, { date: ago(3) }).expect(201); // active for part of that day
    await logReps(alice.agent, pushups.id, 10, { date: ago(2) }).expect(400); // inactive all day
    await logReps(alice.agent, pushups.id, 10).expect(400);
    await logReps(alice.agent, squats.id, 10, { date: ago(1) }).expect(201); // archived only today
    await logReps(alice.agent, squats.id, 10).expect(400); // today follows the live status
  });

  it('lists the exercises of a past day with the target in force then', async () => {
    const { admin, pushups, alice } = await setup();
    await prisma.exerciseTargetHistory.updateMany({ where: { exerciseId: pushups.id }, data: { changedAt: new Date(Date.now() - 30 * DAY_MS) } });
    await admin.patch(`/api/admin/exercises/${pushups.id}`).send({ dailyTarget: 50 }).expect(200);
    await admin.patch(`/api/admin/exercises/${pushups.id}`).send({ status: 'INACTIVE' }).expect(200);

    const past = (await alice.agent.get(`/api/logs/exercises?date=${ago(2)}`).expect(200)).body;
    expect(past).toMatchObject({ date: ago(2), from: ago(10), to: today() });
    expect(past.exercises.map((e: { name: string; dailyTarget: number }) => [e.name, e.dailyTarget])).toEqual([['Push-ups', 20], ['Squats', 30]]);
    const now = (await alice.agent.get(`/api/logs/exercises?date=${today()}`).expect(200)).body;
    expect(now.exercises.map((e: { name: string }) => e.name)).toEqual(['Squats']);
    expect((await alice.agent.get(`/api/logs/exercises?date=${addDays(today(), 1)}`).expect(200)).body.exercises).toEqual([]);
    await alice.agent.get('/api/logs/exercises?date=nope').expect(400);
  });

  it('freezes the target in force on the workout day, so a later admin change does not rewrite the past', async () => {
    const { admin, pushups, alice } = await setup();
    await prisma.exerciseTargetHistory.updateMany({ where: { exerciseId: pushups.id }, data: { changedAt: new Date(Date.now() - 30 * DAY_MS) } });
    await admin.patch(`/api/admin/exercises/${pushups.id}`).send({ dailyTarget: 50 }).expect(200);
    await logReps(alice.agent, pushups.id, 25, { date: ago(3) }).expect(201);
    await admin.patch(`/api/admin/exercises/${pushups.id}`).send({ dailyTarget: 60 }).expect(200);

    const [row] = (await alice.agent.get('/api/stats/history').expect(200)).body.items;
    expect(row).toMatchObject({ date: ago(3), target: 20, completed: true });
    expect((await summary(alice.agent)).goalsCompleted).toBe(1);
  });
});

describe('editing and deleting previous entries (cases 11, 12, 13)', () => {
  it('edits reps, note, day and exercise; statistics follow and empty snapshots are removed', async () => {
    const { pushups, squats, alice } = await setup();
    const log = (await logReps(alice.agent, pushups.id, 10, { date: ago(3) }).expect(201)).body.log;

    await alice.agent.patch(`/api/logs/${log.id}`).send({ reps: 22, note: 'more' }).expect(200);
    expect((await summary(alice.agent)).totalReps).toBe(22);
    expect((await summary(alice.agent)).goalsCompleted).toBe(1);

    const moved = (await alice.agent.patch(`/api/logs/${log.id}`).send({ date: ago(5), exerciseId: squats.id }).expect(200)).body.log;
    expect(moved).toMatchObject({ date: ago(5), exerciseId: squats.id, reps: 22, note: 'more', entryType: 'BACKDATED' });
    const s = await summary(alice.agent);
    expect(s).toMatchObject({ firstActiveDay: ago(5), lastActiveDay: ago(5), goalsCompleted: 0 });
    expect(await prisma.dailyExerciseTarget.findMany({ where: { userId: alice.user.id } })).toEqual([
      expect.objectContaining({ exerciseId: squats.id, date: ago(5), target: 30 }),
    ]);

    // Moved to today it becomes an ordinary entry and counts for today.
    expect((await alice.agent.patch(`/api/logs/${log.id}`).send({ date: today() }).expect(200)).body.log.entryType).toBe('NORMAL');
    expect((await alice.agent.get('/api/dashboard').expect(200)).body.summary.repsToday).toBe(22);

    // The same checks as a new entry.
    expect((await alice.agent.patch(`/api/logs/${log.id}`).send({ date: addDays(today(), 1) }).expect(400)).body.error.code).toBe('DATE_IN_FUTURE');
    expect((await alice.agent.patch(`/api/logs/${log.id}`).send({ date: ago(11) }).expect(400)).body.error.code).toBe('DATE_BEFORE_ACCOUNT');
    await alice.agent.patch(`/api/logs/${log.id}`).send({ userId: 'x' }).expect(400);
    await alice.agent.patch(`/api/logs/${log.id}`).send({ entryType: 'NORMAL' }).expect(400);
    await alice.agent.patch(`/api/logs/${log.id}`).send({}).expect(400);
    expect((await prisma.repLog.findUniqueOrThrow({ where: { id: log.id } })).date).toBe(today());
  });

  it('deletes a previous entry and updates every statistic', async () => {
    const { pushups, alice } = await setup();
    const a = (await logReps(alice.agent, pushups.id, 20, { date: ago(2) }).expect(201)).body.log;
    await logReps(alice.agent, pushups.id, 7, { date: ago(1) }).expect(201);
    expect(await summary(alice.agent)).toMatchObject({ totalReps: 27, activeDays: 2, goalsCompleted: 1 });

    await alice.agent.delete(`/api/logs/${a.id}`).expect(204);
    expect(await summary(alice.agent)).toMatchObject({ totalReps: 7, activeDays: 1, goalsCompleted: 0, firstActiveDay: ago(1) });
    const tl = (await alice.agent.get('/api/stats/timeline?range=7d').expect(200)).body;
    expect(tl.days.find((d: { date: string }) => d.date === ago(2)).total).toBe(0);
    expect(await prisma.dailyExerciseTarget.count({ where: { date: ago(2) } })).toBe(0);
    await alice.agent.delete(`/api/logs/${a.id}`).expect(404);
  });

  it('never lets another user see, change or delete someone else’s previous entries', async () => {
    const { pushups, alice } = await setup();
    const mallory = await userAgent('mallory');
    const log = (await logReps(alice.agent, pushups.id, 10, { date: ago(2) }).expect(201)).body.log;

    await mallory.agent.patch(`/api/logs/${log.id}`).send({ reps: 1 }).expect(404);
    await mallory.agent.patch(`/api/logs/${log.id}`).send({ date: today() }).expect(404);
    await mallory.agent.delete(`/api/logs/${log.id}`).expect(404);
    expect((await mallory.agent.get('/api/logs').expect(200)).body.items).toEqual([]);
    expect(await prisma.repLog.findUniqueOrThrow({ where: { id: log.id } })).toMatchObject({ reps: 10, date: ago(2), userId: alice.user.id });
    // A forged userId in the body is refused, not used.
    await logReps(mallory.agent, pushups.id, 5, { date: today(), userId: alice.user.id }).expect(400);
  });
});

describe('compatibility', () => {
  it('Reset all statistics removes backdated entries too, and only the user’s own (case 14)', async () => {
    const { pushups, alice } = await setup();
    const bob = await userAgent('bob');
    await logReps(alice.agent, pushups.id, 10, { date: ago(4) }).expect(201);
    await logReps(alice.agent, pushups.id, 10).expect(201);
    await logReps(bob.agent, pushups.id, 3).expect(201);

    const res = await alice.agent.post('/api/stats/reset').send({ confirm: 'RESET_ALL_STATISTICS' }).expect(200);
    expect(res.body).toEqual({ deletedLogs: 2, deletedDays: 2, deletedSessions: 0, generation: 1 });
    expect(await summary(alice.agent)).toMatchObject({ totalReps: 0, activeDays: 0 });
    expect((await alice.agent.get('/api/logs').expect(200)).body.total).toBe(0);
    expect(await prisma.repLog.count({ where: { userId: bob.user.id } })).toBe(1);
    // The account remains, and can log past days again from zero.
    await logReps(alice.agent, pushups.id, 4, { date: ago(1) }).expect(201);
    expect((await summary(alice.agent)).totalReps).toBe(4);
  });

  it('leaves entries that existed before this feature untouched (case 15)', async () => {
    const { pushups, alice } = await setup();
    // A row as the old code wrote it: no entryType given, so the column default applies.
    const legacy = await prisma.repLog.create({ data: { userId: alice.user.id, exerciseId: pushups.id, date: ago(6), reps: 9 } });
    await prisma.dailyExerciseTarget.create({ data: { userId: alice.user.id, exerciseId: pushups.id, date: ago(6), target: 20 } });
    expect(legacy.entryType).toBe('NORMAL');

    await logReps(alice.agent, pushups.id, 11, { date: ago(6) }).expect(201);
    expect(await prisma.repLog.findUniqueOrThrow({ where: { id: legacy.id } })).toEqual(legacy);
    expect(await summary(alice.agent)).toMatchObject({ totalReps: 20, activeDays: 1, goalsCompleted: 1 });
  });
});
