import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/db.js';
import { hashPassword } from '../src/lib/password.js';

export const app = createApp();

export async function resetDb() {
  await prisma.syncOperation.deleteMany();
  await prisma.syncChange.deleteMany();
  await prisma.repLog.deleteMany();
  await prisma.durationSession.deleteMany();
  await prisma.dailyExerciseTarget.deleteMany();
  await prisma.exerciseTargetHistory.deleteMany();
  await prisma.exerciseStatusHistory.deleteMany();
  await prisma.exercise.deleteMany();
  await prisma.customIcon.deleteMany();
  await prisma.user.deleteMany();
}

/** Creates the seed-style admin (admin/admin). */
export async function createSeedAdmin() {
  return prisma.user.create({
    data: {
      username: 'admin',
      usernameKey: 'admin',
      email: 'admin@example.com',
      passwordHash: await hashPassword('admin'),
      role: 'ADMIN',
    },
  });
}

/** Logs in as an admin that has already changed its password. Returns a cookie-keeping agent. */
export async function adminAgent() {
  const exists = await prisma.user.findUnique({ where: { username: 'boss' } });
  if (!exists) {
    await prisma.user.create({
      data: { username: 'boss', usernameKey: 'boss', email: 'boss@example.com', passwordHash: await hashPassword('Boss12345'), role: 'ADMIN' },
    });
  }
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ username: 'boss', password: 'Boss12345', portal: 'admin' }).expect(200);
  return agent;
}

export async function userAgent(username: string, timezone = 'UTC') {
  const agent = request.agent(app);
  await agent
    .post('/api/auth/register')
    .send({ username, email: `${username}@example.com`, password: 'Passw0rd!', confirmPassword: 'Passw0rd!', timezone })
    .expect(201);
  const user = await prisma.user.findUniqueOrThrow({ where: { username } });
  return { agent, user };
}

export async function createExercise(admin: request.Agent, body: Record<string, unknown>) {
  const res = await admin.post('/api/admin/exercises').send({ icon: 'dumbbell', ...body }).expect(201);
  return res.body.exercise as { id: string; name: string; dailyTarget: number };
}

export const logReps = (agent: request.Agent, exerciseId: string, reps: number, extra: Record<string, unknown> = {}) =>
  agent.post('/api/logs').send({ exerciseId, reps, ...extra });

export const uuid = randomUUID;
export { prisma, request };
