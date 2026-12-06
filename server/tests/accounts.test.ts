import { beforeEach, describe, expect, it } from 'vitest';
import { adminAgent, app, createExercise, logReps, prisma, request, resetDb, userAgent } from './helpers.js';

beforeEach(resetDb);

async function fixture() {
  const admin = await adminAgent();
  const pushups = await createExercise(admin, { name: 'Push-ups', dailyTarget: 20 });
  const alice = await userAgent('alice');
  const bob = await userAgent('bob');
  await logReps(alice.agent, pushups.id, 12).expect(201);
  await logReps(bob.agent, pushups.id, 7).expect(201);
  return { admin, pushups, alice, bob };
}

const counts = async (userId: string) => ({
  logs: await prisma.repLog.count({ where: { userId } }),
  days: await prisma.dailyExerciseTarget.count({ where: { userId } }),
});

describe('admin: delete user accounts', () => {
  it('deletes a USER with all of their records and nothing else', async () => {
    const { admin, pushups, alice, bob } = await fixture();
    const res = await admin.delete(`/api/admin/users/${alice.user.id}`).expect(200);
    expect(res.body.deleted).toMatchObject({ id: alice.user.id, username: 'alice', deletedLogs: 1, deletedDays: 1 });

    expect(await prisma.user.findUnique({ where: { id: alice.user.id } })).toBeNull();
    // No orphan records left behind.
    expect(await counts(alice.user.id)).toEqual({ logs: 0, days: 0 });
    // Other users and shared data are untouched.
    expect(await counts(bob.user.id)).toEqual({ logs: 1, days: 1 });
    expect(await prisma.exercise.findUnique({ where: { id: pushups.id } })).not.toBeNull();
    expect(await prisma.exerciseTargetHistory.count({ where: { exerciseId: pushups.id } })).toBe(1);
    const dash = await bob.agent.get('/api/dashboard').expect(200);
    expect(dash.body.exercises[0].completed).toBe(7);
  });

  it('removes the account from user lists and overview counts', async () => {
    const { admin, alice } = await fixture();
    expect((await admin.get('/api/admin/overview').expect(200)).body.users).toBe(2);
    await admin.delete(`/api/admin/users/${alice.user.id}`).expect(200);
    const list = (await admin.get('/api/admin/users').expect(200)).body;
    expect(list.items.map((u: { username: string }) => u.username)).not.toContain('alice');
    expect((await admin.get('/api/admin/users?search=alice').expect(200)).body.total).toBe(0);
    const overview = (await admin.get('/api/admin/overview').expect(200)).body;
    expect(overview.users).toBe(1);
    expect(overview.recentUsers.map((u: { username: string }) => u.username)).not.toContain('alice');
  });

  it('ends the deleted user’s session and blocks signing in again', async () => {
    const { admin, alice } = await fixture();
    await admin.delete(`/api/admin/users/${alice.user.id}`).expect(200);
    await alice.agent.get('/api/dashboard').expect(401);
    expect((await alice.agent.get('/api/auth/me').expect(200)).body.user).toBeNull();
    const login = await request(app).post('/api/auth/login').send({ username: 'alice', password: 'Passw0rd!' }).expect(401);
    expect(login.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('does not let a USER delete accounts', async () => {
    const { alice, bob } = await fixture();
    await alice.agent.delete(`/api/admin/users/${bob.user.id}`).expect(403);
    await request(app).delete(`/api/admin/users/${bob.user.id}`).expect(401);
    expect(await prisma.user.findUnique({ where: { id: bob.user.id } })).not.toBeNull();
    expect(await counts(bob.user.id)).toEqual({ logs: 1, days: 1 });
  });

  it('protects admin accounts, including the caller', async () => {
    const admin = await adminAgent();
    const me = await prisma.user.findUniqueOrThrow({ where: { username: 'boss' } });
    const other = await prisma.user.create({
      data: { username: 'admin', usernameKey: 'admin', email: 'admin@example.com', passwordHash: 'x', role: 'ADMIN' },
    });
    for (const id of [me.id, other.id]) {
      const res = await admin.delete(`/api/admin/users/${id}`).expect(403);
      expect(res.body.error.code).toBe('PROTECTED_ACCOUNT');
    }
    expect(await prisma.user.count({ where: { role: 'ADMIN' } })).toBe(2);
    await admin.delete('/api/admin/users/does-not-exist').expect(404);
  });
});

describe('admin: reset a user password', () => {
  it('sets a new password the user signs in with directly', async () => {
    const { admin, alice, bob } = await fixture();
    await admin.post(`/api/admin/users/${alice.user.id}/reset-password`).send({ newPassword: '1234', confirmPassword: '1234' }).expect(204);
    await alice.agent.get('/api/dashboard').expect(401); // old sessions revoked

    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ username: 'alice', password: '1234' }).expect(200);
    expect((await agent.get('/api/dashboard').expect(200)).body.exercises[0].completed).toBe(12);

    await alice.agent.post(`/api/admin/users/${bob.user.id}/reset-password`).send({ newPassword: '1234', confirmPassword: '1234' }).expect(401);
    await admin.post(`/api/admin/users/${bob.user.id}/reset-password`).send({ newPassword: '', confirmPassword: '' }).expect(400);
    await admin.post(`/api/admin/users/${bob.user.id}/reset-password`).send({ newPassword: '1', confirmPassword: '1' }).expect(204);
    await request(app).post('/api/auth/login').send({ username: 'bob', password: '1' }).expect(200);
    const boss = await prisma.user.findUniqueOrThrow({ where: { username: 'boss' } });
    await admin.post(`/api/admin/users/${boss.id}/reset-password`).send({ newPassword: '1234', confirmPassword: '1234' }).expect(403);
  });
});

describe('simple password policy', () => {
  const register = (username: string, password: string) =>
    request(app)
      .post('/api/auth/register')
      .send({ username, email: `${username}@example.com`, password, confirmPassword: password });

  it.each(['1234', 'abcd', '12345678', 'password', 'ABCD', 'a1b2', '1', 'a', '12', ' ', 'كلمة سر', '!@#', 'x'.repeat(128)])('accepts "%s" for registration and sign-in', async (password) => {
    await register('simple', password).expect(201);
    await request(app).post('/api/auth/login').send({ username: 'simple', password }).expect(200);
    const stored = await prisma.user.findUniqueOrThrow({ where: { username: 'simple' } });
    expect(stored.passwordHash).not.toBe(password);
    expect(stored.passwordHash.startsWith('$argon2id$')).toBe(true);
  });

  it.each(['', 'x'.repeat(129)])('rejects %j', async (password) => {
    const res = await register('simple', password).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(await prisma.user.count()).toBe(0);
  });

  it('applies the same rules when changing a password', async () => {
    const { agent } = await userAgent('carol');
    const change = (currentPassword: string, newPassword: string) =>
      agent.post('/api/auth/change-password').send({ currentPassword, newPassword, confirmPassword: newPassword });
    await change('Passw0rd!', '').expect(400);
    await change('Passw0rd!', 'abc').expect(200);
    await change('abc', '1234').expect(200);
    await change('1234', 'password').expect(200);
    await request(app).post('/api/auth/login').send({ username: 'carol', password: 'password' }).expect(200);
  });
});

describe('user: reset all statistics', () => {
  const reset = (agent: request.Agent, body: unknown = { confirm: 'RESET_ALL_STATISTICS' }) => agent.post('/api/stats/reset').send(body);

  it('zeroes every statistic and keeps the account, settings and exercises', async () => {
    const { pushups, alice } = await fixture();
    await alice.agent.patch('/api/profile').send({ timezone: 'Asia/Riyadh' }).expect(200);
    const before = await prisma.user.findUniqueOrThrow({ where: { id: alice.user.id } });

    const res = await reset(alice.agent).expect(200);
    expect(res.body).toMatchObject({ deletedLogs: 1, deletedDays: 1 });
    expect(await counts(alice.user.id)).toEqual({ logs: 0, days: 0 });

    const after = await prisma.user.findUniqueOrThrow({ where: { id: alice.user.id } });
    // username, email, password hash, createdAt, timezone, role, sessions are kept; only the data generation moves on.
    const { dataGeneration, updatedAt: _a, ...kept } = after;
    const { dataGeneration: was, updatedAt: _b, ...orig } = before;
    expect(kept).toEqual(orig);
    expect(dataGeneration).toBe(was + 1);

    const s = (await alice.agent.get('/api/stats/summary').expect(200)).body;
    expect(s).toMatchObject({ totalReps: 0, todayReps: 0, activeDays: 0, goalsCompleted: 0, currentStreak: 0, firstActiveDay: null });
    expect((await alice.agent.get('/api/stats/exercises').expect(200)).body.items).toEqual([]);
    expect((await alice.agent.get('/api/stats/history').expect(200)).body).toMatchObject({ items: [], total: 0 });
    const tl = (await alice.agent.get('/api/stats/timeline?range=7d').expect(200)).body;
    expect(tl.days).toHaveLength(7);
    expect(tl.days.every((d: { total: number }) => d.total === 0)).toBe(true);
    expect(tl.totals.reps).toBe(0);

    const dash = (await alice.agent.get('/api/dashboard').expect(200)).body;
    expect(dash.exercises).toHaveLength(1);
    expect(dash.exercises[0]).toMatchObject({ id: pushups.id, completed: 0, status: 'NOT_STARTED' });

    // Logging works normally again, and credentials still work.
    await logReps(alice.agent, pushups.id, 3).expect(201);
    expect((await alice.agent.get('/api/stats/summary').expect(200)).body.totalReps).toBe(3);
    await request(app).post('/api/auth/login').send({ username: 'alice', password: 'Passw0rd!' }).expect(200);
  });

  it('never touches other users’ data, even when another id is sent', async () => {
    const { alice, bob } = await fixture();
    for (const body of [
      { confirm: 'RESET_ALL_STATISTICS', userId: bob.user.id },
      { confirm: 'RESET_ALL_STATISTICS', user: { id: bob.user.id } },
    ]) {
      await reset(alice.agent, body).expect(400);
    }
    await alice.agent.post(`/api/stats/reset?userId=${bob.user.id}`).send({ confirm: 'RESET_ALL_STATISTICS' }).expect(200);
    expect(await counts(alice.user.id)).toEqual({ logs: 0, days: 0 });
    expect(await counts(bob.user.id)).toEqual({ logs: 1, days: 1 });
    expect((await bob.agent.get('/api/stats/summary').expect(200)).body.totalReps).toBe(7);
  });

  it('requires the explicit confirmation value and a USER session', async () => {
    const { admin, alice } = await fixture();
    await reset(alice.agent, {}).expect(400);
    await reset(alice.agent, { confirm: true }).expect(400);
    await request(app).post('/api/stats/reset').send({ confirm: 'RESET_ALL_STATISTICS' }).expect(401);
    await reset(admin).expect(403);
    expect(await counts(alice.user.id)).toEqual({ logs: 1, days: 1 });
  });

  it('is safe to repeat', async () => {
    const { alice } = await fixture();
    await reset(alice.agent).expect(200);
    expect((await reset(alice.agent).expect(200)).body).toMatchObject({ deletedLogs: 0, deletedDays: 0 });
  });
});
