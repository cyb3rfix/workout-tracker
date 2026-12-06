import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { testEnv } from '../vitest.config.js';

/** Builds a fresh test database from the real migrations. */
export default function setup() {
  for (const f of ['test.db', 'test.db-journal']) fs.rmSync(path.join('prisma', f), { force: true });
  execSync('npx prisma migrate deploy', { env: { ...process.env, ...testEnv }, stdio: 'pipe' });
}
