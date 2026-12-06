import { defineConfig } from 'vitest/config';

export const testEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: 'file:./test.db',
  JWT_SECRET: 'test-secret-that-is-long-enough-for-hs256-signing',
  CLIENT_ORIGIN: 'http://localhost:5173',
};

export default defineConfig({
  test: {
    env: testEnv,
    globalSetup: ['./tests/global-setup.ts'],
    setupFiles: ['./tests/setup.ts'],
    // Tests share one SQLite file, so files run sequentially.
    fileParallelism: false,
    // Worker threads: the forked-process pool crashes intermittently on Windows (exit 0xC0000409).
    pool: 'threads',
    testTimeout: 20000,
    hookTimeout: 60000,
  },
});
