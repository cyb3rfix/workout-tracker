import { beforeEach, describe, expect, it } from 'vitest';
import { adminAgent, app, createSeedAdmin, prisma, request, resetDb, userAgent } from './helpers.js';

beforeEach(resetDb);

const registration = {
  username: 'alice',
  email: 'alice@example.com',
  password: 'Passw0rd!',
  confirmPassword: 'Passw0rd!',
  timezone: 'Asia/Riyadh',
};

describe('registration', () => {
  it('creates a USER account, hashes the password with Argon2id and starts a session', async () => {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/register').send(registration).expect(201);
    expect(res.body.user).toMatchObject({ username: 'alice', email: 'alice@example.com', role: 'USER', timezone: 'Asia/Riyadh' });
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(res.headers['set-cookie'][0]).toMatch(/HttpOnly/i);
    expect(res.headers['set-cookie'][0]).toMatch(/SameSite=Strict/i);

    const stored = await prisma.user.findUniqueOrThrow({ where: { username: 'alice' } });
    expect(stored.passwordHash).not.toContain('Passw0rd!');
    expect(stored.passwordHash.startsWith('$argon2id$')).toBe(true);

    const me = await agent.get('/api/auth/me').expect(200);
    expect(me.body.user.username).toBe('alice');
  });

  it('rejects duplicate usernames and emails (case-insensitive)', async () => {
    await request(app).post('/api/auth/register').send(registration).expect(201);
    const dupUser = await request(app)
      .post('/api/auth/register')
      .send({ ...registration, username: 'ALICE', email: 'other@example.com' })
      .expect(409);
    expect(dupUser.body.error.code).toBe('USERNAME_TAKEN');
    const dupEmail = await request(app)
      .post('/api/auth/register')
      .send({ ...registration, username: 'alice2', email: 'Alice@Example.com' })
      .expect(409);
    expect(dupEmail.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('validates input', async () => {
    const cases = [
      { ...registration, confirmPassword: 'Different1' },
      { ...registration, password: '', confirmPassword: '' },
      { ...registration, email: 'not-an-email' },
      { ...registration, username: '   ' },
      { ...registration, username: 'line\nbreak' },
      { ...registration, timezone: 'Mars/Olympus' },
    ];
    for (const body of cases) {
      const res = await request(app).post('/api/auth/register').send(body).expect(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
    expect(await prisma.user.count()).toBe(0);
  });

  it('cannot create an admin through public registration (mass assignment)', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ ...registration, role: 'ADMIN' })
      .expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(await prisma.user.count({ where: { role: 'ADMIN' } })).toBe(0);
  });
});

describe('admin login', () => {
  it('logs in with the seeded admin/admin and can work right away; changing the password is optional', async () => {
    await createSeedAdmin();
    const agent = request.agent(app);
    const login = await agent.post('/api/auth/login').send({ username: 'admin', password: 'admin', portal: 'admin' }).expect(200);
    expect(login.body.user.role).toBe('ADMIN');
    expect(login.body.user).not.toHaveProperty('mustChangePassword');
    await agent.get('/api/admin/exercises').expect(200);

    await agent
      .post('/api/auth/change-password')
      .send({ currentPassword: 'admin', newPassword: 'admin', confirmPassword: 'admin' })
      .expect(400);
    await agent
      .post('/api/auth/change-password')
      .send({ currentPassword: 'wrong', newPassword: 'NewAdmin123', confirmPassword: 'NewAdmin123' })
      .expect(400);
    const changed = await agent
      .post('/api/auth/change-password')
      .send({ currentPassword: 'admin', newPassword: 'NewAdmin123', confirmPassword: 'NewAdmin123' })
      .expect(200);
    expect(changed.body.user.username).toBe('admin');
    await agent.get('/api/admin/exercises').expect(200);

    // The old password no longer works; the new one does.
    await request(app).post('/api/auth/login').send({ username: 'admin', password: 'admin', portal: 'admin' }).expect(401);
    await request(app).post('/api/auth/login').send({ username: 'admin', password: 'NewAdmin123', portal: 'admin' }).expect(200);
  });

  it('revokes other sessions after a password change', async () => {
    await createSeedAdmin();
    const first = request.agent(app);
    const second = request.agent(app);
    await first.post('/api/auth/login').send({ username: 'admin', password: 'admin', portal: 'admin' }).expect(200);
    await second.post('/api/auth/login').send({ username: 'admin', password: 'admin', portal: 'admin' }).expect(200);
    await first
      .post('/api/auth/change-password')
      .send({ currentPassword: 'admin', newPassword: 'NewAdmin123', confirmPassword: 'NewAdmin123' })
      .expect(200);
    const me = await second.get('/api/auth/me').expect(200);
    expect(me.body.user).toBeNull();
  });

  it('admins must use the admin portal and users the user portal', async () => {
    await createSeedAdmin();
    const res = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'admin', portal: 'user' }).expect(403);
    expect(res.body.error.code).toBe('WRONG_PORTAL');
    await userAgent('bob');
    await request(app).post('/api/auth/login').send({ username: 'bob', password: 'Passw0rd!', portal: 'admin' }).expect(403);
  });
});

describe('user login', () => {
  it('logs in by username or email and logs out', async () => {
    await userAgent('carol');
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ username: 'Carol', password: 'Passw0rd!' }).expect(200);
    await agent.get('/api/dashboard').expect(200);
    await agent.post('/api/auth/logout').expect(204);
    await agent.get('/api/dashboard').expect(401);
    await request(app).post('/api/auth/login').send({ username: 'carol@example.com', password: 'Passw0rd!' }).expect(200);
  });

  it('returns the same generic error for unknown users and wrong passwords', async () => {
    await userAgent('dave');
    const a = await request(app).post('/api/auth/login').send({ username: 'dave', password: 'wrong' }).expect(401);
    const b = await request(app).post('/api/auth/login').send({ username: 'nobody', password: 'wrong' }).expect(401);
    expect(a.body.error.message).toBe(b.body.error.message);
  });

  it('rate-limits repeated failed logins', async () => {
    await userAgent('erin');
    for (let i = 0; i < 5; i++) {
      await request(app).post('/api/auth/login').send({ username: 'erin', password: 'wrong' }).expect(401);
    }
    const limited = await request(app).post('/api/auth/login').send({ username: 'erin', password: 'Passw0rd!' }).expect(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
  });
});

describe('role-based access control', () => {
  it('blocks a USER from every admin endpoint', async () => {
    const { agent } = await userAgent('frank');
    await agent.get('/api/admin/overview').expect(403);
    await agent.get('/api/admin/exercises').expect(403);
    await agent.get('/api/admin/users').expect(403);
    await agent.post('/api/admin/exercises').send({ name: 'Hack', dailyTarget: 1 }).expect(403);
    expect(await prisma.exercise.count()).toBe(0);
  });

  it('requires authentication for protected endpoints', async () => {
    for (const path of ['/api/dashboard', '/api/stats/summary', '/api/admin/exercises', '/api/admin/users']) {
      await request(app).get(path).expect(401);
    }
  });

  it('rejects forged or tampered session cookies', async () => {
    await request(app).get('/api/dashboard').set('Cookie', 'wt_session=eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.').expect(401);
  });

  it('keeps admins out of user-only endpoints', async () => {
    const admin = await adminAgent();
    await admin.get('/api/dashboard').expect(403);
  });

  it('rejects cross-origin state-changing requests', async () => {
    await request(app)
      .post('/api/auth/register')
      .set('Origin', 'https://evil.example')
      .send(registration)
      .expect(403);
  });
});
