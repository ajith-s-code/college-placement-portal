import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { cleanupExpiredAuthRecords } from '../src/auth/cleanup.js';
import { hashPassword } from '../src/auth/crypto.js';
import { serverEnvSchema } from '../src/config/env.js';
import { DEFAULT_RATE_LIMITS } from '../src/middleware/rateLimit.js';
import type { DbPool } from '../src/db/types.js';
import { createMailer } from '../src/mail/mailer.js';
import { TEST_MFA_KEY, generateTotpCode } from './helpers/mfa.js';
import { createMigratedTestDb } from './helpers/testDb.js';

const openDbs: DbPool[] = [];

function buildEnv(): CreateAppOptions['env'] {
  return {
    APP_BASE_URL: 'http://localhost:5173',
    TRUST_PROXY: false,
    SESSION_COOKIE_NAME: 'placement_session',
    SESSION_COOKIE_SECURE: false,
    SESSION_TTL_HOURS: 24,
    CSRF_COOKIE_NAME: 'placement_csrf',
    MAX_FAILED_LOGINS: 20,
    LOCKOUT_MINUTES: 15,
    AUTH_TOKEN_EXPIRY_HOURS: 24,
    PASSWORD_RESET_EXPIRY_MINUTES: 60,
    TURNSTILE_ENABLED: true,
    TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
    EMAIL_MODE: 'memory',
    EMAIL_FROM: 'Test <noreply@example.edu>',
    SMTP_PORT: 587,
    SMTP_SECURE: false,
    UPLOAD_DIR: './storage/test-uploads',
    MAX_RESUME_BYTES: 1024 * 1024,
    MAX_FORM_PROOF_BYTES: 1024 * 1024,
    MAX_ATTACHMENT_BYTES: 1024 * 1024,
    MAX_DRIVE_IMAGE_BYTES: 4 * 1024 * 1024,
    MAX_PREP_FILE_BYTES: 1024 * 1024,
    MAX_CSV_BYTES: 1024 * 1024,
    MAX_CSV_ROWS: 100,
    UPLOADS_ENABLED: false,
    MFA_ENCRYPTION_KEY: TEST_MFA_KEY,
  };
}

afterEach(async () => {
  while (openDbs.length > 0) {
    await openDbs.pop()!.close();
  }
});

describe('PostgreSQL-backed rate limits (shared across instances, hashed keys, fail closed)', () => {
  it('shares login, password reset, and two-step code limits across two separate app instances and stores only hashed keys', async () => {
    const db = await createMigratedTestDb();
    openDbs.push(db);
    const env = buildEnv();
    const mailer = createMailer({ mode: 'memory', from: env.EMAIL_FROM });

    const sharedLimits = {
      loginMax: 20,
      loginAccountMax: 3,
      loginWindowMs: 60_000,
      resetMax: 20,
      resetAccountMax: 2,
      resetWindowMs: 60_000,
      mfaIpMax: 20,
      mfaUserMax: 3,
      mfaWindowMs: 60_000,
    };

    const appA = createApp({
      db,
      env,
      mailer,
      verifyTurnstile: async () => ({ success: true }),
      rateLimits: sharedLimits,
    });
    const appB = createApp({
      db,
      env,
      mailer,
      verifyTurnstile: async () => ({ success: true }),
      rateLimits: sharedLimits,
    });

    const deptId = (
      await db.query<{ id: number }>(
        "INSERT INTO departments (code, name, stream) VALUES ('U-CS', 'B.Sc. Computer Science (Unaided)', 'unaided') RETURNING id",
      )
    ).rows[0]!.id;
    const password = 'ValidFakePassword!2026';
    const pwHash = await hashPassword(password);
    const mkUser = async (email: string, role: 'super_admin' | 'student', dId: number | null) =>
      (
        await db.query<{ id: string }>(
          `INSERT INTO users (name, email, password_hash, role, department_id, must_change_password, is_active, activated_at)
           VALUES ($1, $1, $2, $3::user_role, $4, FALSE, TRUE, now())
           RETURNING id::text AS id`,
          [email, pwHash, role, dId],
        )
      ).rows[0]!.id;

    const saId = await mkUser('sa@fake.edu', 'super_admin', null);
    await mkUser('alice@fake.edu', 'student', deptId);
    await mkUser('bob@fake.edu', 'student', deptId);

    // 1. Login per-account limit shared across appA and appB (3 max):
    expect((await request(appA).post('/api/auth/login').send({ email: 'alice@fake.edu', password: 'wrong', turnstileToken: 'ok' })).status).toBe(401);
    expect((await request(appB).post('/api/auth/login').send({ email: 'alice@fake.edu', password: 'wrong', turnstileToken: 'ok' })).status).toBe(401);
    expect((await request(appA).post('/api/auth/login').send({ email: 'alice@fake.edu', password: 'wrong', turnstileToken: 'ok' })).status).toBe(401);
    const aliceBlocked = await request(appB)
      .post('/api/auth/login')
      .send({ email: 'alice@fake.edu', password: 'wrong', turnstileToken: 'ok' });
    expect(aliceBlocked.status).toBe(429);
    expect(aliceBlocked.body.code).toBe('rate_limit_exceeded');

    // Shared college Wi-Fi: bob@fake.edu on the exact same IP can STILL sign in!
    const bobOk = await request(appB)
      .post('/api/auth/login')
      .send({ email: 'bob@fake.edu', password, turnstileToken: 'ok' });
    expect(bobOk.status).toBe(200);

    // 2. Password reset per-account limit shared across appA and appB (2 max):
    expect((await request(appA).post('/api/auth/password-reset/request').send({ email: 'bob@fake.edu', turnstileToken: 'ok' })).status).toBe(200);
    expect((await request(appB).post('/api/auth/password-reset/request').send({ email: 'bob@fake.edu', turnstileToken: 'ok' })).status).toBe(200);
    const resetBlocked = await request(appA)
      .post('/api/auth/password-reset/request')
      .send({ email: 'bob@fake.edu', turnstileToken: 'ok' });
    expect(resetBlocked.status).toBe(429);

    // 3. Two-step code check (MFA) per-user limit shared across appA and appB (3 max):
    const saAgentA = request.agent(appA);
    const saLogin = await saAgentA
      .post('/api/auth/login')
      .send({ email: 'sa@fake.edu', password, turnstileToken: 'ok' });
    expect(saLogin.status).toBe(200);
    const csrf = saLogin.body.csrfToken as string;
    const cookieHeader = saLogin.headers['set-cookie'];

    const startRes = await saAgentA.post('/api/auth/mfa/setup/start').set('X-CSRF-Token', csrf);
    expect(startRes.status).toBe(200);
    const secret = startRes.body.manualKey as string;

    // 1st attempt on appA (wrong code), 2nd on appB (wrong code), 3rd on appA (wrong code), 4th on appB -> 429!
    const mfaReq = (target: typeof appA, code: string) =>
      request(target)
        .post('/api/auth/mfa/setup/confirm')
        .set('Cookie', cookieHeader!)
        .set('X-CSRF-Token', csrf)
        .send({ code });

    expect((await mfaReq(appA, '000000')).status).toBe(401);
    expect((await mfaReq(appB, '111111')).status).toBe(401);
    expect((await mfaReq(appA, '222222')).status).toBe(401);
    const validNow = generateTotpCode(secret, 'sa@fake.edu');
    const mfaBlocked = await mfaReq(appB, validNow);
    expect(mfaBlocked.status).toBe(429);
    expect(mfaBlocked.body.code).toBe('rate_limit_exceeded');

    // 4. Verify stored bucket_key values contain NO raw IP, email, or user ID.
    const buckets = await db.query<{ bucket_key: string }>(
      'SELECT bucket_key FROM rate_limit_buckets',
    );
    expect(buckets.rows.length).toBeGreaterThan(0);
    for (const { bucket_key } of buckets.rows) {
      expect(bucket_key).not.toContain('127.0.0.1');
      expect(bucket_key).not.toContain('::1');
      expect(bucket_key).not.toContain('alice@fake.edu');
      expect(bucket_key).not.toContain('bob@fake.edu');
      expect(bucket_key).not.toContain('sa@fake.edu');
      expect(bucket_key).not.toBe(`mfa:user:${saId}`);
      expect(bucket_key).toMatch(/^(login|reset|mfa):(ip|acct|user):[0-9a-f]{64}$/);
    }

    // 5. Verify cleanup deletes expired buckets while leaving active ones.
    await db.query(
      "INSERT INTO rate_limit_buckets (bucket_key, hits, reset_at) VALUES ('login:ip:expired', 5, now() - interval '1 minute')",
    );
    const cleanup = await cleanupExpiredAuthRecords(db);
    expect(cleanup.deletedRateLimits).toBe(1);
    const stillActive = await db.query<{ cnt: string }>(
      'SELECT count(*)::text AS cnt FROM rate_limit_buckets',
    );
    expect(Number(stillActive.rows[0]!.cnt)).toBeGreaterThan(0);
  });

  it('fails closed with 503 when the PostgreSQL rate-limit store errors', async () => {
    const db = await createMigratedTestDb();
    openDbs.push(db);
    const env = buildEnv();
    const mailer = createMailer({ mode: 'memory', from: env.EMAIL_FROM });

    const brokenDb: DbPool = {
      ...db,
      query: (async (sql: string, values?: unknown[]) => {
        if (sql.includes('rate_limit_buckets')) {
          throw new Error('Simulated DB outage');
        }
        return db.query(sql, values);
      }) as DbPool['query'],
      withTransaction: db.withTransaction.bind(db),
      close: db.close.bind(db),
    };

    const app = createApp({
      db: brokenDb,
      env,
      mailer,
      verifyTurnstile: async () => ({ success: true }),
    });

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'alice@fake.edu', password: 'password', turnstileToken: 'ok' });
    expect(loginRes.status).toBe(503);
    expect(loginRes.body.code).toBe('rate_limit_unavailable');

    const resetRes = await request(app)
      .post('/api/auth/password-reset/request')
      .send({ email: 'alice@fake.edu', turnstileToken: 'ok' });
    expect(resetRes.status).toBe(503);
    expect(resetRes.body.code).toBe('rate_limit_unavailable');
  });

  it('defaults per-IP login limit to 600 / 15 min and applies environment overrides', async () => {
    expect(DEFAULT_RATE_LIMITS.loginIpMax).toBe(600);
    expect(DEFAULT_RATE_LIMITS.loginAccountMax).toBe(10);
    expect(DEFAULT_RATE_LIMITS.loginWindowMs).toBe(15 * 60 * 1000);
    expect(DEFAULT_RATE_LIMITS.tokenMax).toBe(600);
    expect(DEFAULT_RATE_LIMITS.tokenWindowMs).toBe(15 * 60 * 1000);
    expect(DEFAULT_RATE_LIMITS.apiMax).toBe(3000);
    expect(DEFAULT_RATE_LIMITS.apiWindowMs).toBe(60 * 1000);

    const parsed = serverEnvSchema.parse({
      DATABASE_URL: 'postgres://localhost/ignored',
      RATE_LIMIT_LOGIN_IP_MAX: '2',
      RATE_LIMIT_LOGIN_ACCOUNT_MAX: '9',
    });
    expect(parsed.RATE_LIMIT_LOGIN_IP_MAX).toBe(2);
    expect(parsed.RATE_LIMIT_LOGIN_ACCOUNT_MAX).toBe(9);

    const defaults = serverEnvSchema.parse({ DATABASE_URL: 'postgres://localhost/ignored' });
    expect(defaults.RATE_LIMIT_LOGIN_IP_MAX).toBe(600);
    expect(defaults.RATE_LIMIT_LOGIN_ACCOUNT_MAX).toBe(10);
    expect(defaults.RATE_LIMIT_TOKEN_MAX).toBe(600);
    expect(defaults.RATE_LIMIT_TOKEN_WINDOW_MINUTES).toBe(15);
    expect(defaults.RATE_LIMIT_API_MAX).toBe(3000);
    expect(defaults.RATE_LIMIT_API_WINDOW_MINUTES).toBe(1);

    const db = await createMigratedTestDb();
    openDbs.push(db);
    const app = createApp({
      db,
      env: { ...buildEnv(), RATE_LIMIT_LOGIN_IP_MAX: 2, RATE_LIMIT_LOGIN_ACCOUNT_MAX: 9 },
      mailer: createMailer({ mode: 'memory', from: 'Test <noreply@example.edu>' }),
      verifyTurnstile: async () => ({ success: true }),
    });

    expect((await request(app).post('/api/auth/login').send({ email: 'u1@fake.edu', password: 'pw', turnstileToken: 'ok' })).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send({ email: 'u2@fake.edu', password: 'pw', turnstileToken: 'ok' })).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send({ email: 'u3@fake.edu', password: 'pw', turnstileToken: 'ok' })).status).toBe(429);
  });
});
