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

const booleanString = z
  .union([z.boolean(), z.string()])
  .transform((val) => {
    if (typeof val === 'boolean') return val;
    const normalized = val.trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes';
  });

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

export const devSeedEnvSchema = z.object({
  NODE_ENV: z.literal('development', {
    error: 'db:seed with demo passwords is only allowed when NODE_ENV=development.',
  }),
  DEV_SUPER_ADMIN_PASSWORD: z
    .string()
    .min(12, 'DEV_SUPER_ADMIN_PASSWORD must be at least 12 characters long')
    .max(200),
  DEV_OFFICER_PASSWORD: z
    .string()
    .min(12, 'DEV_OFFICER_PASSWORD must be at least 12 characters long')
    .max(200),
  DEV_COORDINATOR_PASSWORD: z
    .string()
    .min(12, 'DEV_COORDINATOR_PASSWORD must be at least 12 characters long')
    .max(200),
  DEV_STUDENT_PASSWORD: z
    .string()
    .min(12, 'DEV_STUDENT_PASSWORD must be at least 12 characters long')
    .max(200),
});

export const serverEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  APP_BASE_URL: z.string().url().default('http://localhost:5173'),
  API_BASE_URL: z.string().url().default('http://localhost:4000'),
  TRUST_PROXY: booleanString.default(false),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

  SESSION_COOKIE_NAME: z.string().min(1).default('placement_session'),
  SESSION_COOKIE_SECURE: booleanString.default(false),
  SESSION_TTL_HOURS: z.coerce.number().int().positive().default(24),
  CSRF_COOKIE_NAME: z.string().min(1).default('placement_csrf'),

  MAX_FAILED_LOGINS: z.coerce.number().int().positive().default(5),
  LOCKOUT_MINUTES: z.coerce.number().int().positive().default(15),
  AUTH_TOKEN_EXPIRY_HOURS: z.coerce.number().int().positive().default(24),
  PASSWORD_RESET_EXPIRY_MINUTES: z.coerce.number().int().positive().default(60),

  RATE_LIMIT_LOGIN_IP_MAX: z.coerce.number().int().positive().default(600),
  RATE_LIMIT_LOGIN_ACCOUNT_MAX: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_LOGIN_WINDOW_MINUTES: z.coerce.number().int().positive().default(15),
  RATE_LIMIT_RESET_IP_MAX: z.coerce.number().int().positive().default(30),
  RATE_LIMIT_RESET_ACCOUNT_MAX: z.coerce.number().int().positive().default(5),
  RATE_LIMIT_RESET_WINDOW_MINUTES: z.coerce.number().int().positive().default(15),
  RATE_LIMIT_MFA_IP_MAX: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_MFA_USER_MAX: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_MFA_WINDOW_MINUTES: z.coerce.number().int().positive().default(15),
  RATE_LIMIT_TOKEN_MAX: z.coerce.number().int().positive().default(600),
  RATE_LIMIT_TOKEN_WINDOW_MINUTES: z.coerce.number().int().positive().default(15),
  RATE_LIMIT_API_MAX: z.coerce.number().int().positive().default(3000),
  RATE_LIMIT_API_WINDOW_MINUTES: z.coerce.number().int().positive().default(1),

  TURNSTILE_ENABLED: booleanString.default(true),
  TURNSTILE_SITE_KEY: z.string().default('1x00000000000000000000AA'),
  TURNSTILE_SECRET_KEY: z.string().default('1x0000000000000000000000000000000AA'),

  EMAIL_MODE: z.enum(['smtp', 'console', 'memory', 'disabled']).default('console'),
  EMAIL_FROM: z.string().min(3).default('Campus Placement Cell <noreply@example.edu>'),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_SECURE: booleanString.default(false),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),

  DEMO_MODE: booleanString.default(false),
  DEMO_OFFICER_EMAIL: z.string().trim().email().default('officer1@campus-fake.edu'),
  MFA_ENCRYPTION_KEY: z.string().optional(),
  UPLOADS_ENABLED: booleanString.default(true),
  CLAMAV_ENABLED: booleanString.default(false),
  CLAMAV_HOST: z.string().trim().min(1).default('127.0.0.1'),
  CLAMAV_PORT: z.coerce.number().int().positive().max(65535).default(3310),
  CLAMAV_TIMEOUT_MS: z.coerce.number().int().positive().max(60_000).default(10_000),
  CRON_SECRET: z.string().optional(),

  PG_POOL_MAX: z.coerce.number().int().min(1).max(50).default(20),
  PG_POOL_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1000).default(30_000),

  UPLOAD_DIR: z.string().min(1).default('./storage/uploads'),
  MAX_RESUME_BYTES: z.coerce.number().int().positive().default(5 * 1024 * 1024),
  MAX_FORM_PROOF_BYTES: z.coerce.number().int().positive().default(5 * 1024 * 1024),
  MAX_ATTACHMENT_BYTES: z.coerce.number().int().positive().default(10 * 1024 * 1024),
  MAX_DRIVE_IMAGE_BYTES: z.coerce.number().int().positive().default(4 * 1024 * 1024),
  MAX_PREP_FILE_BYTES: z.coerce.number().int().positive().default(15 * 1024 * 1024),
  MAX_CSV_BYTES: z.coerce.number().int().positive().default(5 * 1024 * 1024),
  MAX_CSV_ROWS: z.coerce.number().int().positive().default(2000),

  WORKER_ENABLED: booleanString.default(true),
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(5000),
  WORKER_MAX_EMAIL_ATTEMPTS: z.coerce.number().int().positive().default(5),
  WORKER_LEASE_SECONDS: z.coerce.number().int().positive().default(120),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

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

export function loadDevSeedEnv() {
  return devSeedEnvSchema.parse(process.env);
}

export function loadServerEnv(): ServerEnv {
  const env = serverEnvSchema.parse(process.env);
  if (env.NODE_ENV === 'production') {
    if (!env.APP_BASE_URL.startsWith('https://')) {
      throw new Error('APP_BASE_URL must use https:// in production.');
    }
    if (!env.SESSION_COOKIE_SECURE) {
      throw new Error('SESSION_COOKIE_SECURE must be true in production.');
    }
    if (env.DEMO_MODE) {
      if (env.EMAIL_MODE !== 'disabled' && env.EMAIL_MODE !== 'smtp') {
        throw new Error('EMAIL_MODE must be disabled or smtp in production demo mode.');
      }
      if (env.EMAIL_MODE === 'smtp' && !env.SMTP_HOST?.trim()) {
        throw new Error('SMTP_HOST is required when EMAIL_MODE=smtp.');
      }
    } else {
      if (env.EMAIL_MODE !== 'smtp') {
        throw new Error('EMAIL_MODE must be smtp in production.');
      }
      if (!env.SMTP_HOST?.trim()) {
        throw new Error('SMTP_HOST is required in production.');
      }
    }
    if (!env.TURNSTILE_ENABLED || env.TURNSTILE_SECRET_KEY.startsWith('1x00000000')) {
      throw new Error('Production must enable Turnstile with a real secret key.');
    }
    if (!env.MFA_ENCRYPTION_KEY?.trim()) {
      throw new Error('MFA_ENCRYPTION_KEY is required in production.');
    }
    // Validate key format without ever logging its value.
    const trimmedKey = env.MFA_ENCRYPTION_KEY.trim();
    const isValidHex = /^[0-9a-fA-F]{64}$/.test(trimmedKey);
    const isValidB64 = Buffer.from(trimmedKey, 'base64').length === 32;
    if (!isValidHex && !isValidB64) {
      throw new Error('MFA_ENCRYPTION_KEY must be a 32-byte base64 or 64-char hex key.');
    }
  }
  return env;
}
