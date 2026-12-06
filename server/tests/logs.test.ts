import { beforeEach, describe, expect, it } from 'vitest';
import { addDays, dayInTimezone } from '../src/lib/dates.js';
import { adminAgent, createExercise, logReps, prisma, resetDb, userAgent, uuid } from './helpers.js';

beforeEach(resetDb);

async function setup() {
  const admin = await adminAgent();
  const pushups = await createExercise(admin, { name: 'Push-ups', dailyTarget: 20 });
  const alice = await userAgent('alice');
  return { admin, pushups, alice };
}

describe('logging reps', () => {
  it('sums several logs on the same day and updates progress', async () => {
    const { pushups, alice } = await setup();
    await logReps(alice.agent, pushups.id, 5, { note: 'morning' }).expect(201);
    let dash = await alice.agent.get('/api/dashboard').expect(200);
    expect(dash.body.exercises[0]).toMatchObject({ completed: 5, remaining: 15, progress: 25, status: 'IN_PROGRESS' });

    await logReps(alice.agent, pushups.id, 7, { note: 'noon' }).expect(201);
    dash = await alice.agent.get('/api/dashboard').expect(200);
    expect(dash.body.exercises[0]).toMatchObject({ completed: 12, remaining: 8, progress: 60, status: 'IN_PROGRESS' });

    await logReps(alice.agent, pushups.id, 8, { note: 'evening' }).expect(201);
    dash = await alice.agent.get('/api/dashboard').expect(200);
    expect(dash.body.exercises[0]).toMatchObject({ completed: 20, remaining: 0, progress: 100, status: 'COMPLETED' });
    expect(dash.body.exercises[0].logs.map((l: { note: string }) => l.note)).toEqual(['morning', 'noon', 'evening']);
  });

  it('allows going over the daily target', async () => {
    const { pushups, alice } = await setup();
    await logReps(alice.agent, pushups.id, 35).expect(201);
    const dash = await alice.agent.get('/api/dashboard').expect(200);
    expect(dash.body.exercises[0]).toMatchObject({ completed: 35, remaining: 0, progress: 175, status: 'COMPLETED' });
  });

  it('rejects zero, negative, fractional and non-numeric reps', async () => {
    const { pushups, alice } = await setup();
    for (const reps of [0, -3, 2.5, '5', null, 10_001, Number.NaN]) {
      await alice.agent.post('/api/logs').send({ exerciseId: pushups.id, reps }).expect(400);
    }
    await alice.agent.post('/api/logs').send({ exerciseId: pushups.id }).expect(400);
    expect(await prisma.repLog.count()).toBe(0);
  });

  it('rejects a client-supplied userId and dates outside the account range', async () => {
    const { pushups, alice } = await setup();
    const bob = await userAgent('bob');
    await logReps(alice.agent, pushups.id, 5, { userId: bob.user.id }).expect(400);
    await logReps(alice.agent, pushups.id, 5, { entryType: 'NORMAL' }).expect(400);
    await logReps(alice.agent, pushups.id, 5, { date: '2020-01-01' }).expect(400);
    expect(await prisma.repLog.count()).toBe(0);

    await logReps(alice.agent, pushups.id, 5).expect(201);
    const log = await prisma.repLog.findFirstOrThrow();
    expect(log.userId).toBe(alice.user.id);
    expect(log.date).toBe(dayInTimezone('UTC'));
  });

  it('is idempotent for retried requests with the same clientRequestId', async () => {
    const { pushups, alice } = await setup();
    const key = uuid();
    await logReps(alice.agent, pushups.id, 5, { clientRequestId: key }).expect(201);
    await logReps(alice.agent, pushups.id, 5, { clientRequestId: key }).expect(200);
    await Promise.all([1, 2, 3].map(() => logReps(alice.agent, pushups.id, 5, { clientRequestId: key })));
    expect(await prisma.repLog.count()).toBe(1);
  });

  it('records the day in the user timezone', async () => {
    const admin = await adminAgent();
    // Available from two days ago so that every timezone already has access.
    const ex = await createExercise(admin, { name: 'Squats', dailyTarget: 30, availableFrom: addDays(dayInTimezone('UTC'), -2) });
    const kiri = await userAgent('kiri', 'Pacific/Kiritimati'); // UTC+14
    const samoa = await userAgent('pago', 'Pacific/Pago_Pago'); // UTC-11
    await logReps(kiri.agent, ex.id, 1).expect(201);
    await logReps(samoa.agent, ex.id, 1).expect(201);
    const logs = await prisma.repLog.findMany({ include: { user: true } });
    for (const l of logs) expect(l.date).toBe(dayInTimezone(l.user.timezone));
  });
});

describe('correcting logs', () => {
  it('edits and deletes the user’s own logs and keeps totals exact', async () => {
    const { pushups, alice } = await setup();
    const a = (await logReps(alice.agent, pushups.id, 5).expect(201)).body.log;
    const b = (await logReps(alice.agent, pushups.id, 7).expect(201)).body.log;

    await alice.agent.patch(`/api/logs/${a.id}`).send({ reps: 9, note: 'fixed' }).expect(200);
    let dash = await alice.agent.get('/api/dashboard').expect(200);
    expect(dash.body.exercises[0].completed).toBe(16);

    await alice.agent.patch(`/api/logs/${a.id}`).send({ reps: 0 }).expect(400);
    await alice.agent.patch(`/api/logs/${a.id}`).send({}).expect(400);

    await alice.agent.delete(`/api/logs/${b.id}`).expect(204);
    dash = await alice.agent.get('/api/dashboard').expect(200);
    expect(dash.body.exercises[0].completed).toBe(9);
    await alice.agent.delete(`/api/logs/${b.id}`).expect(404);
  });

  it('prevents a user from changing or deleting another user’s logs (IDOR)', async () => {
    const { pushups, alice } = await setup();
    const mallory = await userAgent('mallory');
    const log = (await logReps(alice.agent, pushups.id, 10).expect(201)).body.log;

    await mallory.agent.patch(`/api/logs/${log.id}`).send({ reps: 1 }).expect(404);
    await mallory.agent.delete(`/api/logs/${log.id}`).expect(404);

    const stored = await prisma.repLog.findUniqueOrThrow({ where: { id: log.id } });
    expect(stored.reps).toBe(10);
    // Mallory's own views never include Alice's data.
    expect((await mallory.agent.get('/api/stats/summary').expect(200)).body.totalReps).toBe(0);
    expect((await mallory.agent.get('/api/dashboard').expect(200)).body.exercises[0].completed).toBe(0);
  });

  it('lets the owner correct and delete entries of past days too', async () => {
    const { pushups, alice } = await setup();
    const yesterday = addDays(dayInTimezone('UTC'), -1);
    const old = await prisma.repLog.create({
      data: { userId: alice.user.id, exerciseId: pushups.id, date: yesterday, reps: 10 },
    });
    await alice.agent.patch(`/api/logs/${old.id}`).send({ reps: 12 }).expect(200);
    expect((await prisma.repLog.findUniqueOrThrow({ where: { id: old.id } })).reps).toBe(12);
    await alice.agent.delete(`/api/logs/${old.id}`).expect(204);
    expect(await prisma.repLog.count()).toBe(0);
  });

  it('enforces positive reps at the database level too', async () => {
    const { pushups, alice } = await setup();
    await expect(
      prisma.repLog.create({ data: { userId: alice.user.id, exerciseId: pushups.id, date: dayInTimezone('UTC'), reps: -1 } }),
    ).rejects.toThrow();
  });
});
