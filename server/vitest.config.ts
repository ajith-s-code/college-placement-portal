import { config as loadDotenv } from 'dotenv';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootEnvPath = resolve(__dirname, '../.env');
if (existsSync(rootEnvPath)) {
  loadDotenv({ path: rootEnvPath });
}

export default defineConfig({
  test: {
    // When running against a single live PostgreSQL database via TEST_DATABASE_URL,
    // run test files sequentially so schema resets never collide.
    fileParallelism: !process.env.TEST_DATABASE_URL,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
