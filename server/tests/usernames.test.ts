import { beforeEach, describe, expect, it } from 'vitest';
import { usernameKey } from '../src/lib/username.js';
import { adminAgent, app, prisma, request, resetDb } from './helpers.js';

beforeEach(resetDb);

let n = 0;
const register = (username: unknown, email = `u${++n}@example.com`) =>
  request(app).post('/api/auth/register').send({ username, email, password: 'pass1234', confirmPassword: 'pass1234' });
const login = (username: string, password = 'pass1234') => request(app).post('/api/auth/login').send({ username, password });

const ACCEPTED = [
  'علي نائل', // Arabic with a space
  'محمد_العراقي',
  'Ali Nael',
  'Ali_2005',
  'علي@البصرة',
  'CyberFix!',
  'علي123_Ali', // mixed scripts and digits
  '☆Ali☆',
  'مستخدم جديد 2026',
  'لاعب ٢٠٢٦', // Arabic-Indic digits
  'Ali 💪🏽',
  '👨‍👩‍👧 family', // ZWJ emoji sequence
  'a', // no arbitrary minimum
  'x'.repeat(64),
  '<script>alert(1)</script>',
  "Robert'); DROP TABLE \"User\";--",
];

describe('flexible usernames', () => {
  it.each(ACCEPTED)('registers and signs in as %j, stored exactly as typed', async (name) => {
    const res = await register(name).expect(201);
    expect(res.body.user.username).toBe(name);
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: res.body.user.id } });
    expect(stored.username).toBe(name);
    expect(stored.usernameKey).toBe(usernameKey(name));
    // The internal id is independent of the name.
    expect(stored.id).toMatch(/^c[a-z0-9]{20,}$/);

    const agent = request.agent(app);
    const signedIn = await agent.post('/api/auth/login').send({ username: name, password: 'pass1234' }).expect(200);
    expect(signedIn.body.user.id).toBe(stored.id);
    expect((await agent.get('/api/auth/me').expect(200)).body.user.username).toBe(name);
  });

  it('only trims leading and trailing whitespace', async () => {
    const res = await register('  Ali  Nael  ').expect(201);
    expect(res.body.user.username).toBe('Ali  Nael');
  });

  it.each([
    ['empty', ''],
    ['spaces only', '     '],
    ['tabs/newlines only', '\t\n '],
    ['a line break', 'Ali\nNael'],
    ['a control character', 'Ali\u0007'],
    ['a right-to-left override', 'Ali‮evil'],
    ['a zero-width space', 'Ali​'],
    ['a byte-order mark inside', 'Al﻿i'],
    ['an invisible Hangul filler', 'ㅤ'],
    ['only Arabic tatweel', 'ـــ'],
    ['stacked combining marks', 'Á̂̃̄̅'],
    ['a private-use character', 'Ali'],
    ['an email address', 'someone@example.com'],
    ['over 64 visible characters', 'x'.repeat(65)],
    ['not a string', 42],
  ])('rejects %s', async (_label, name) => {
    const res = await register(name).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details).toContainEqual(expect.objectContaining({ path: 'username' }));
    expect(await prisma.user.count()).toBe(0);
  });

  it.each([
    ['Ali Nael', 'ali nael'],
    ['Ali Nael', 'ALI   NAEL'],
    ['Ali Nael', 'ＡＬＩ ＮＡＥＬ'], // full-width letters
    ['علي', 'علـي'], // tatweel
    ['علي', 'عَلِي'], // short vowels
    ['☆Ali☆', '☆ali☆'],
  ])('treats %j and %j as the same name', async (first, second) => {
    await register(first).expect(201);
    const dup = await register(second).expect(409);
    expect(dup.body.error.code).toBe('USERNAME_TAKEN');
    // Signing in with either spelling reaches the same account.
    const a = await login(first).expect(200);
    const b = await login(second).expect(200);
    expect(b.body.user.id).toBe(a.body.user.id);
    expect(b.body.user.username).toBe(first);
  });

  it.each([
    ['علي', 'على'], // different letters
    ['أحمد', 'احمد'], // hamza is a real letter difference
    ['Ali_2005', 'Ali 2005'],
    ['Ali', 'Ali!'],
  ])('keeps %j and %j as different names', async (first, second) => {
    await register(first).expect(201);
    await register(second).expect(201);
    expect(await prisma.user.count()).toBe(2);
  });

  it('lets a user change the spelling of their own name, but not take another one', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({ username: 'ali nael', email: 'ali@example.com', password: 'pass1234', confirmPassword: 'pass1234' }).expect(201);
    await register('محمد_العراقي').expect(201);
    const change = (username: string) => agent.patch('/api/profile').send({ username, currentPassword: 'pass1234' });

    expect((await change('Ali Nael').expect(200)).body.user.username).toBe('Ali Nael');
    expect((await change('محمد_العراقي').expect(409)).body.error.code).toBe('USERNAME_TAKEN');
    expect((await change('علي نائل ⭐').expect(200)).body.user.username).toBe('علي نائل ⭐');
    await change('   ').expect(400);
    await login('علي نائل ⭐').expect(200);
    await login('Ali Nael').expect(401);
  });

  it('shows names unchanged in the admin list and finds them by search', async () => {
    const admin = await adminAgent();
    for (const name of ['علي نائل', 'Ali_2005', '☆Ali☆', 'CyberFix!']) await register(name).expect(201);
    const list = (await admin.get('/api/admin/users?pageSize=100').expect(200)).body;
    expect(list.items.map((u: { username: string }) => u.username)).toEqual(expect.arrayContaining(['علي نائل', 'Ali_2005', '☆Ali☆', 'CyberFix!']));

    const search = async (q: string) =>
      (await admin.get(`/api/admin/users?search=${encodeURIComponent(q)}`).expect(200)).body.items.map((u: { username: string }) => u.username);
    expect(await search('علي')).toEqual(['علي نائل']);
    expect(await search('ALI_')).toEqual(['Ali_2005']);
    expect(await search('☆')).toEqual(['☆Ali☆']);
    // "_" and "%" are literal characters, not wildcards.
    expect(await search('_')).toEqual(['Ali_2005']);
    expect(await search('%')).toEqual([]);
  });

  it('returns names as JSON data, never as markup', async () => {
    const name = '<img src=x onerror=alert(1)>';
    const res = await register(name).expect(201);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body.user.username).toBe(name);
  });
});

describe('usernameKey', () => {
  it('folds case, width, whitespace runs and Arabic decorations only', () => {
    expect(usernameKey('  Ali   Nael ')).toBe('ali nael');
    expect(usernameKey('ＡＬＩ')).toBe('ali');
    expect(usernameKey('عَلـيّ')).toBe('علي');
    expect(usernameKey('أحمد')).toBe('أحمد');
    expect(usernameKey('☆Ali☆')).toBe('☆ali☆');
  });
});
