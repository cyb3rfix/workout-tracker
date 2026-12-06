import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { addDays, dayInTimezone } from '../src/lib/dates.js';
import { EXERCISE_ICONS } from '../src/lib/validation.js';
import { adminAgent, createExercise, logReps, prisma, resetDb, userAgent } from './helpers.js';

beforeEach(resetDb);

describe('admin exercise management', () => {
  it('adds an exercise that immediately appears on user dashboards', async () => {
    const admin = await adminAgent();
    const ex = await createExercise(admin, { name: 'Push-ups', description: 'Chest to floor', dailyTarget: 20, icon: 'arm' });
    expect(ex).toMatchObject({ name: 'Push-ups', dailyTarget: 20, status: 'ACTIVE' });

    const stored = await prisma.exercise.findUniqueOrThrow({ where: { id: ex.id } });
    expect(stored.publishedAt).toBeInstanceOf(Date);
    expect(stored.updatedAt).toBeInstanceOf(Date);
    expect(await prisma.exerciseTargetHistory.count({ where: { exerciseId: ex.id } })).toBe(1);

    const { agent } = await userAgent('alice');
    const dash = await agent.get('/api/dashboard').expect(200);
    expect(dash.body.exercises).toHaveLength(1);
    expect(dash.body.exercises[0]).toMatchObject({ name: 'Push-ups', dailyTarget: 20, completed: 0, remaining: 20, progress: 0 });
  });

  it('validates exercise input and rejects duplicates', async () => {
    const admin = await adminAgent();
    for (const body of [
      { name: '', dailyTarget: 10 },
      { name: 'Squats', dailyTarget: 0 },
      { name: 'Squats', dailyTarget: -5 },
      { name: 'Squats', dailyTarget: 2.5 },
      { name: 'Squats', dailyTarget: '10' },
      { name: 'Squats', dailyTarget: 10, icon: 'unknown' },
      { name: 'Squats', dailyTarget: 10, availableFrom: '2026-02-30' },
      { name: 'Squats', dailyTarget: 10, createdById: 'x' },
    ]) {
      await admin.post('/api/admin/exercises').send(body).expect(400);
    }
    await createExercise(admin, { name: 'Squats', dailyTarget: 30 });
    const dup = await admin.post('/api/admin/exercises').send({ name: 'squats', dailyTarget: 10 }).expect(409);
    expect(dup.body.error.code).toBe('EXERCISE_EXISTS');
  });

  it('changes the daily target without touching past logs and records the change', async () => {
    const admin = await adminAgent();
    const ex = await createExercise(admin, { name: 'Squats', dailyTarget: 30 });
    const { agent } = await userAgent('bob');
    await logReps(agent, ex.id, 12).expect(201);

    const res = await admin.patch(`/api/admin/exercises/${ex.id}`).send({ dailyTarget: 40 }).expect(200);
    expect(res.body.exercise.dailyTarget).toBe(40);

    const dash = await agent.get('/api/dashboard').expect(200);
    expect(dash.body.exercises[0]).toMatchObject({ dailyTarget: 40, completed: 12, remaining: 28, progress: 30 });
    expect(await prisma.repLog.findMany({ where: { exerciseId: ex.id } })).toMatchObject([{ reps: 12 }]);

    const detail = await admin.get(`/api/admin/exercises/${ex.id}`).expect(200);
    expect(detail.body.exercise.targetHistory.map((h: { dailyTarget: number }) => h.dailyTarget)).toEqual([40, 30]);
  });

  it('hides inactive and not-yet-available exercises from users and refuses logs for them', async () => {
    const admin = await adminAgent();
    const inactive = await createExercise(admin, { name: 'Sit-ups', dailyTarget: 15, status: 'INACTIVE' });
    const future = await createExercise(admin, {
      name: 'Burpees',
      dailyTarget: 10,
      availableFrom: addDays(dayInTimezone('UTC'), 3),
    });
    const { agent } = await userAgent('carol');
    const dash = await agent.get('/api/dashboard').expect(200);
    expect(dash.body.exercises).toHaveLength(0);
    expect((await logReps(agent, inactive.id, 5).expect(400)).body.error.code).toBe('EXERCISE_UNAVAILABLE');
    await logReps(agent, future.id, 5).expect(400);
  });

  it('keeps history when an exercise is deactivated', async () => {
    const admin = await adminAgent();
    const ex = await createExercise(admin, { name: 'Pull-ups', dailyTarget: 10 });
    const { agent } = await userAgent('dave');
    await logReps(agent, ex.id, 6).expect(201);
    await logReps(agent, ex.id, 5).expect(201);

    await admin.patch(`/api/admin/exercises/${ex.id}`).send({ status: 'INACTIVE' }).expect(200);

    expect((await agent.get('/api/dashboard').expect(200)).body.exercises).toHaveLength(0);
    const stats = await agent.get('/api/stats/exercises').expect(200);
    expect(stats.body.items).toHaveLength(1);
    expect(stats.body.items[0]).toMatchObject({ name: 'Pull-ups', totalReps: 11, status: 'INACTIVE', goalsCompleted: 1 });
    const history = await agent.get('/api/stats/history').expect(200);
    expect(history.body.items[0]).toMatchObject({ exerciseName: 'Pull-ups', reps: 11, logs: 2 });
  });

  it('soft-deletes exercises with activity and hard-deletes unused ones', async () => {
    const admin = await adminAgent();
    const used = await createExercise(admin, { name: 'Lunges', dailyTarget: 20 });
    const unused = await createExercise(admin, { name: 'Planks', dailyTarget: 3 });
    const { agent } = await userAgent('erin');
    await logReps(agent, used.id, 20).expect(201);

    expect((await admin.delete(`/api/admin/exercises/${used.id}`).expect(200)).body.result).toBe('archived');
    expect((await admin.delete(`/api/admin/exercises/${unused.id}`).expect(200)).body.result).toBe('deleted');
    await admin.delete(`/api/admin/exercises/${unused.id}`).expect(404);

    expect(await prisma.exercise.findUnique({ where: { id: unused.id } })).toBeNull();
    expect(await prisma.repLog.count({ where: { exerciseId: used.id } })).toBe(1);
    const list = await admin.get('/api/admin/exercises').expect(200);
    expect(list.body.items).toHaveLength(0);

    // The user still sees their history and totals for the deleted exercise.
    const stats = await agent.get('/api/stats/exercises').expect(200);
    expect(stats.body.items[0]).toMatchObject({ name: 'Lunges', totalReps: 20, status: 'DELETED' });
    const summary = await agent.get('/api/stats/summary').expect(200);
    expect(summary.body.totalReps).toBe(20);
  });

  it('lists registered users with pagination and search', async () => {
    const admin = await adminAgent();
    for (const name of ['user1', 'user2', 'user3']) await userAgent(name);
    const page1 = await admin.get('/api/admin/users?page=1&pageSize=2').expect(200);
    expect(page1.body).toMatchObject({ total: 4, totalPages: 2, page: 1 });
    expect(page1.body.items).toHaveLength(2);
    expect(page1.body.items[0].passwordHash).toBeUndefined();
    const search = await admin.get('/api/admin/users?search=USER2').expect(200);
    expect(search.body.items.map((u: { username: string }) => u.username)).toEqual(['user2']);
    await admin.get('/api/admin/users?pageSize=1000').expect(400);
  });
});

describe('exercise icons', () => {
  it('stores every icon key, returns it to users and lets the admin change it', async () => {
    const admin = await adminAgent();
    const ids: string[] = [];
    for (const [i, icon] of EXERCISE_ICONS.entries()) {
      const ex = await createExercise(admin, { name: `Exercise ${i}`, dailyTarget: 10, icon });
      expect(ex.icon).toBe(icon);
      ids.push(ex.id);
    }
    const { agent } = await userAgent('alice');
    const dash = await agent.get('/api/dashboard').expect(200);
    expect(dash.body.exercises.map((e: { icon: string }) => e.icon).sort()).toEqual([...EXERCISE_ICONS].sort());

    // Original keys stay valid, and an edit can move an exercise to one of the newer icons and back.
    const res = await admin.patch(`/api/admin/exercises/${ids[1]}`).send({ icon: 'push-up' }).expect(200);
    expect(res.body.exercise.icon).toBe('push-up');
    await admin.patch(`/api/admin/exercises/${ids[1]}`).send({ icon: 'arm' }).expect(200);
    expect((await prisma.exercise.findUniqueOrThrow({ where: { id: ids[1] } })).icon).toBe('arm');
    await admin.patch(`/api/admin/exercises/${ids[1]}`).send({ icon: '<svg/>' }).expect(400);
  });

  it('keeps the client icon catalogue in step with the server', () => {
    const src = readFileSync(new URL('../../client/src/components/ExerciseIcon.tsx', import.meta.url), 'utf8');
    const block = src.slice(src.indexOf('export const EXERCISE_ICONS = {'), src.indexOf('} satisfies Record<string, IconComponent>'));
    const clientKeys = [...block.matchAll(/^\s+'?([a-z-]+)'?:/gm)].map((m) => m[1]);
    expect(clientKeys.sort()).toEqual([...EXERCISE_ICONS].sort());
  });
});
