import { config as loadDotenv } from 'dotenv';
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../../..');
const rootEnvPath = resolve(repoRoot, '.env');
if (existsSync(rootEnvPath)) {
  loadDotenv({ path: rootEnvPath });
} else {
  loadDotenv();
}

export const dbEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
});

export const bootstrapAdminEnvSchema = z.object({
  SUPER_ADMIN_NAME: z.string().trim().min(2).max(120),
  SUPER_ADMIN_EMAIL: z.string().trim().email().max(254),
  SUPER_ADMIN_PASSWORD: z
    .string()
    .min(12, 'SUPER_ADMIN_PASSWORD must be at least 12 characters long')
    .max(200),
});

export function getRepoRoot(): string {
  return repoRoot;
}

export function getMigrationsDir(): string {
  return resolve(repoRoot, 'migrations');
}

export function loadDbEnv() {
  return dbEnvSchema.parse(process.env);
}

export function loadBootstrapAdminEnv() {
  return bootstrapAdminEnvSchema.parse(process.env);
}
