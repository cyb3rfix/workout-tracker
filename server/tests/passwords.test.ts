import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashPassword, verifyPassword } from '../src/lib/password.js';
import { adminAgent, app, prisma, request, resetDb } from './helpers.js';

beforeEach(resetDb);
afterEach(() => vi.restoreAllMocks());

let n = 0;
const register = (password: string, agent = request.agent(app)) => {
  const username = `p${++n}`;
  return {
    username,
    agent,
    res: agent.post('/api/auth/register').send({ username, email: `${username}@example.com`, password, confirmPassword: password }),
  };
};

describe('any non-empty password, used directly with no forced change', () => {
  it.each([
    ['a single letter', 'a'],
    ['a single digit', '1'],
    ['two digits', '12'],
    ['four digits', '1234'],
    ['an Arabic letter', 'ب'],
    ['a single space', ' '],
  ])('registers with %s, signs in and reaches the dashboard', async (_label, password) => {
    const { username, res } = register(password);
    const created = await res.expect(201);
    expect(created.body.user).not.toHaveProperty('mustChangePassword');

    const agent = request.agent(app);
    const login = await agent.post('/api/auth/login').send({ username, password }).expect(200);
    expect(login.body.user.username).toBe(username);
    expect(login.body.user).not.toHaveProperty('mustChangePassword');
    // Straight into the account: every protected API answers 200, nothing asks for a new password.
    await agent.get('/api/dashboard').expect(200);
    await agent.get('/api/stats/summary').expect(200);
    expect((await agent.get('/api/auth/me').expect(200)).body.user.username).toBe(username);

    // Still a salted Argon2id hash, never the password itself.
    const stored = await prisma.user.findUniqueOrThrow({ where: { username } });
    expect(stored.passwordHash).toMatch(/^\$argon2id\$v=19\$m=\d+,t=\d+,p=\d+\$/);
    expect(stored.passwordHash).not.toContain(`$${password}$`);
    await agent.post('/api/auth/login').send({ username, password: `${password}x` }).expect(401);
  });

  // Each value is taken exactly as typed: "0" is not empty, and "0", "00", "000" and "0000" are four different passwords.
  const table = ['0', '00', '000', '0000', '1', 'a', 'A', '12', '1234', 'abcd', '!', '@', 'ع', 'علي'];
  it.each(table)('full cycle with %j: register, sign out, sign in, session, dashboard', async (password) => {
    const { username, agent, res } = register(password);
    await res.expect(201);
    await agent.post('/api/auth/logout').expect(204);
    expect((await agent.get('/api/auth/me').expect(200)).body.user).toBeNull();
    await agent.get('/api/dashboard').expect(401);

    const login = await agent.post('/api/auth/login').send({ username, password }).expect(200);
    expect(String(login.headers['set-cookie'])).toMatch(/HttpOnly/i);
    // The session cookie works for the session check and every page's data, with no password-change gate.
    expect((await agent.get('/api/auth/me').expect(200)).body.user.username).toBe(username);
    for (const path of ['/api/dashboard', '/api/stats/summary', '/api/auth/me']) {
      const r = await agent.get(path);
      expect(r.status).toBe(200);
      expect(JSON.stringify(r.body)).not.toMatch(/must change|PASSWORD_CHANGE/i);
    }

    // No trimming, number conversion or truncation: only the exact string matches.
    const others = table.filter((p) => p !== password).concat([` ${password}`, `${password} `, `${password}${password}`]);
    const stored = await prisma.user.findUniqueOrThrow({ where: { username } });
    expect(stored.passwordHash).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(stored.passwordHash, password)).toBe(true);
    for (const wrong of others) expect(await verifyPassword(stored.passwordHash, wrong)).toBe(false);
    await request(app).post('/api/auth/login').send({ username, password: `${password} ` }).expect(401);
  });

  it('takes "0" as text: a JSON number is refused, never coerced', async () => {
    await request(app).post('/api/auth/register').send({ username: 'num', email: 'num@example.com', password: 0, confirmPassword: 0 }).expect(400);
    await register('0').res.expect(201);
  });

  it('hashes the same short password differently for each account', async () => {
    await register('1').res.expect(201);
    await register('1').res.expect(201);
    const hashes = (await prisma.user.findMany({ select: { passwordHash: true } })).map((u) => u.passwordHash);
    expect(new Set(hashes).size).toBe(2);
  });

  it('rejects only an empty password (and one over the technical limit)', async () => {
    for (const password of ['', 'x'.repeat(129)]) {
      const res = await register(password).res.expect(400);
      expect(res.body.error.details).toContainEqual(expect.objectContaining({ path: 'password' }));
    }
    const missing = await request(app).post('/api/auth/register').send({ username: 'nopass', email: 'nopass@example.com' }).expect(400);
    expect(missing.body.error.code).toBe('VALIDATION_ERROR');
    await request(app).post('/api/auth/login').send({ username: 'nopass', password: '' }).expect(400);
    expect(await prisma.user.count()).toBe(0);
  });

  it('lets a user change to, and an admin reset to, a one-character password', async () => {
    const { username, agent, res } = register('Passw0rd!');
    await res.expect(201);
    await agent.post('/api/auth/change-password').send({ currentPassword: 'Passw0rd!', newPassword: '7', confirmPassword: '7' }).expect(200);
    await agent.get('/api/dashboard').expect(200);
    await request(app).post('/api/auth/login').send({ username, password: '7' }).expect(200);

    const admin = await adminAgent();
    const user = await prisma.user.findUniqueOrThrow({ where: { username } });
    await admin.post(`/api/admin/users/${user.id}/reset-password`).send({ newPassword: 'z', confirmPassword: 'z' }).expect(204);
    const after = request.agent(app);
    await after.post('/api/auth/login').send({ username, password: 'z' }).expect(200);
    await after.get('/api/dashboard').expect(200);
  });

  it('keeps existing accounts and their stored hashes working unchanged', async () => {
    // An account created before this change, with its own hash.
    const passwordHash = await hashPassword('OldPassw0rd!');
    const old = await prisma.user.create({
      data: { username: 'veteran', usernameKey: 'veteran', email: 'veteran@example.com', passwordHash },
    });
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ username: 'veteran', password: 'OldPassw0rd!' }).expect(200);
    await agent.get('/api/dashboard').expect(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: old.id } })).passwordHash).toBe(passwordHash);
    await request(app).post('/api/auth/login').send({ username: 'veteran', password: 'wrong' }).expect(401);
  });

  it('never writes a password to the logs', async () => {
    const lines: string[] = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, m).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(' ')));
    }
    const secret = 'Zq9-unique-secret';
    const { username, res } = register(secret);
    await res.expect(201);
    await request(app).post('/api/auth/login').send({ username, password: secret }).expect(200);
    await request(app).post('/api/auth/login').send({ username, password: `${secret}-wrong` }).expect(401);
    expect(lines.join('\n')).not.toContain(secret);
  });
});
