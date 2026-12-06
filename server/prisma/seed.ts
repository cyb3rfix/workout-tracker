/**
 * Creates the initial ADMIN account if none exists. Safe to run repeatedly.
 * The admin signs in with SEED_ADMIN_PASSWORD directly; changing it later is optional.
 *
 *   npm run db:seed                      # uses SEED_ADMIN_* from .env
 *   npm run db:seed -- --with-exercises  # also adds sample exercises (development only)
 */
import { PrismaClient } from '@prisma/client';
import { hashPassword } from '../src/lib/password.js';
import { usernameKey } from '../src/lib/username.js';
import { usernameSchema } from '../src/lib/validation.js';
import { addDays, dayInTimezone } from '../src/lib/dates.js';

const prisma = new PrismaClient();

async function main() {
  const parsed = usernameSchema.safeParse(process.env.SEED_ADMIN_USERNAME ?? 'admin');
  if (!parsed.success) throw new Error(`SEED_ADMIN_USERNAME: ${parsed.error.issues[0].message}`);
  const username = parsed.data;
  const key = usernameKey(username);
  const email = (process.env.SEED_ADMIN_EMAIL ?? 'admin@example.com').trim().toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD ?? 'admin';

  const existingAdmin = await prisma.user.findFirst({ where: { role: 'ADMIN' } });
  let adminId = existingAdmin?.id;
  if (existingAdmin) {
    console.log(`An admin account already exists (${existingAdmin.username}); nothing to create.`);
  } else {
    const clash = await prisma.user.findFirst({ where: { OR: [{ usernameKey: key }, { email }] } });
    if (clash) throw new Error(`Cannot create admin: username "${username}" or email "${email}" is already used`);
    const admin = await prisma.user.create({
      data: { username, usernameKey: key, email, passwordHash: await hashPassword(password), role: 'ADMIN' },
    });
    adminId = admin.id;
    console.log(`Created admin "${username}".`);
  }

  if (process.argv.includes('--with-exercises')) {
    const samples = [
      { name: 'Push-ups', icon: 'push-up', dailyTarget: 20, description: 'Keep your body straight and lower your chest to the floor.' },
      { name: 'Squats', icon: 'squat', dailyTarget: 30, description: 'Feet shoulder-width apart, hips back, knees over toes.' },
      { name: 'Sit-ups', icon: 'sit-up', dailyTarget: 15, description: null },
      { name: 'Pull-ups', icon: 'pullup', dailyTarget: 10, description: 'Full range of motion, chin over the bar.' },
    ];
    for (const s of samples) {
      if (await prisma.exercise.findFirst({ where: { name: s.name, deletedAt: null } })) continue;
      const ex = await prisma.exercise.create({
        data: { ...s, availableFrom: addDays(dayInTimezone('UTC'), -1), createdById: adminId },
      });
      await prisma.exerciseTargetHistory.create({ data: { exerciseId: ex.id, dailyTarget: ex.dailyTarget } });
      await prisma.exerciseStatusHistory.create({ data: { exerciseId: ex.id, status: ex.status } });
      console.log(`Added sample exercise ${s.name}`);
    }
  }
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
