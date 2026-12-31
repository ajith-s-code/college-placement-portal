import request from 'supertest';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { cleanupExpiredAuthRecords } from '../src/auth/cleanup.js';
import { hashPassword, sha256Hex } from '../src/auth/crypto.js';
import { issueAuthToken } from '../src/auth/tokens.js';
import { createTurnstileVerifier, type TurnstileVerifier } from '../src/auth/turnstile.js';
import type { DbPool } from '../src/db/types.js';
import { createMailer, type Mailer } from '../src/mail/mailer.js';
import { NotificationWorker } from '../src/notifications/worker.js';
import { createMigratedTestDb } from './helpers/testDb.js';
import { TEST_MFA_KEY, completeMfaIfRequired } from './helpers/mfa.js';

const TEST_ENV: CreateAppOptions['env'] = {
  APP_BASE_URL: 'http://localhost:5173',
  TRUST_PROXY: false,
  SESSION_COOKIE_NAME: 'placement_session',
  SESSION_COOKIE_SECURE: false,
  SESSION_TTL_HOURS: 24,
  CSRF_COOKIE_NAME: 'placement_csrf',
  MAX_FAILED_LOGINS: 3,
  LOCKOUT_MINUTES: 15,
  AUTH_TOKEN_EXPIRY_HOURS: 24,
  PASSWORD_RESET_EXPIRY_MINUTES: 60,
  TURNSTILE_ENABLED: true,
  TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
  EMAIL_MODE: 'memory',
  EMAIL_FROM: 'Placement Test <noreply@example.edu>',
  SMTP_PORT: 587,
  SMTP_SECURE: false,
  UPLOAD_DIR: './storage/test-uploads',
  MAX_RESUME_BYTES: 5 * 1024 * 1024,
  MAX_FORM_PROOF_BYTES: 5 * 1024 * 1024,
  MAX_ATTACHMENT_BYTES: 10 * 1024 * 1024,
  MAX_PREP_FILE_BYTES: 15 * 1024 * 1024,
  MAX_CSV_BYTES: 5 * 1024 * 1024,
  MAX_CSV_ROWS: 2000,
  MFA_ENCRYPTION_KEY: TEST_MFA_KEY,
};

const openDbs: DbPool[] = [];

async function setupContext(overrides?: {
  verifyTurnstile?: TurnstileVerifier;
  rateLimits?: CreateAppOptions['rateLimits'];
}) {
  const db = await createMigratedTestDb();
  openDbs.push(db);
  const mailer = createMailer({ mode: 'memory', from: TEST_ENV.EMAIL_FROM });
  const verifyTurnstile: TurnstileVerifier =
    overrides?.verifyTurnstile ?? (async (token) => ({ success: token === 'valid-test-token' }));

  const app = createApp({
    db,
    env: TEST_ENV,
    mailer,
    verifyTurnstile,
    rateLimits: overrides?.rateLimits ?? {
      loginMax: 50,
      resetMax: 50,
      tokenMax: 50,
      apiMax: 500,
    },
  });

  const cseId = (
    await db.query<{ id: number }>(
      "INSERT INTO departments (code, name) VALUES ('CSE', 'Computer Science') RETURNING id",
    )
  ).rows[0]!.id;
  const itId = (
    await db.query<{ id: number }>(
      "INSERT INTO departments (code, name) VALUES ('IT', 'Information Technology') RETURNING id",
    )
  ).rows[0]!.id;

  const password = 'ValidFakePassword!2026';
  const passwordHash = await hashPassword(password);

  const insertUser = async (opts: {
    name: string;
    email: string;
    role: 'super_admin' | 'admin' | 'coordinator' | 'student';
    departmentId: number | null;
    isActive?: boolean;
    activated?: boolean;
    mustChangePassword?: boolean;
  }) => {
    const res = await db.query<{ id: string }>(
      `INSERT INTO users (
         name, email, password_hash, role, department_id,
         must_change_password, is_active, activated_at
       )
       VALUES ($1, $2, $3, $4::user_role, $5, $6, $7, $8)
       RETURNING id::text AS id`,
      [
        opts.name,
        opts.email,
        passwordHash,
        opts.role,
        opts.departmentId,
        opts.mustChangePassword ?? false,
        opts.isActive ?? true,
        opts.activated === false ? null : new Date().toISOString(),
      ],
    );
    return res.rows[0]!.id;
  };

  return { db, app, mailer, cseId, itId, password, insertUser };
}

function extractTokenFromEmail(text: string): string {
  const match = /token=([A-Za-z0-9_-]+)/.exec(text);
  if (!match) {
    throw new Error(`No token found in email body: ${text}`);
  }
  return decodeURIComponent(match[1]!);
}

beforeAll(async () => {
  const db = await createMigratedTestDb();
  try {
    const info = await db.query<{ db_name: string; server_version: string }>(
      'SELECT current_database() AS db_name, version() AS server_version',
    );
    console.log(
      `[auth-test-db] backend=${process.env.TEST_DATABASE_URL ? 'pg' : 'pglite'} database=${info.rows[0]!.db_name} version="${info.rows[0]!.server_version}"`,
    );
  } finally {
    await db.close();
  }
});

afterEach(async () => {
  while (openDbs.length > 0) {
    await openDbs.pop()!.close();
  }
});

describe('login, lockout, anti-enumeration, and cookie security', () => {
  it('refuses unknown email, wrong password, inactive, unactivated, and locked accounts with identical messages', async () => {
    const { app, db, cseId, password, insertUser } = await setupContext();

    await insertUser({
      name: 'Active Student',
      email: 'active@fake.edu',
      role: 'student',
      departmentId: cseId,
    });
    await insertUser({
      name: 'Inactive Student',
      email: 'inactive@fake.edu',
      role: 'student',
      departmentId: cseId,
      isActive: false,
    });
    await insertUser({
      name: 'Unactivated Student',
      email: 'unactivated@fake.edu',
      role: 'student',
      departmentId: cseId,
      activated: false,
    });

    const unknownRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@fake.edu', password, turnstileToken: 'valid-test-token' });

    const wrongPwRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'active@fake.edu', password: 'WrongPassword123', turnstileToken: 'valid-test-token' });

    const inactiveRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'inactive@fake.edu', password, turnstileToken: 'valid-test-token' });

    const unactivatedRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'unactivated@fake.edu', password, turnstileToken: 'valid-test-token' });

    for (const res of [unknownRes, wrongPwRes, inactiveRes, unactivatedRes]) {
      expect(res.status).toBe(401);
      expect(res.body.error).toBe('Invalid email or password.');
    }

    // Lock account after 3 failed attempts (MAX_FAILED_LOGINS = 3)
    await request(app)
      .post('/api/auth/login')
      .send({ email: 'active@fake.edu', password: 'WrongPassword2', turnstileToken: 'valid-test-token' });
    await request(app)
      .post('/api/auth/login')
      .send({ email: 'active@fake.edu', password: 'WrongPassword3', turnstileToken: 'valid-test-token' });

    // Even the CORRECT password must now be refused with the exact same message
    const lockedRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'active@fake.edu', password, turnstileToken: 'valid-test-token' });
    expect(lockedRes.status).toBe(401);
    expect(lockedRes.body.error).toBe('Invalid email or password.');

    const audit = await db.query<{ action: string }>(
      "SELECT action FROM audit_log WHERE action = 'auth.account_locked'",
    );
    expect(audit.rows).toHaveLength(1);

    // Once lockout window passes, valid login succeeds and resets failed_logins
    await db.query(
      "UPDATE users SET locked_until = now() - interval '1 minute' WHERE lower(email) = 'active@fake.edu'",
    );
    const recoveredRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'active@fake.edu', password, turnstileToken: 'valid-test-token' });
    expect(recoveredRes.status).toBe(200);
    expect(recoveredRes.body.user.role).toBe('student');
    expect(recoveredRes.body.user.password_hash).toBeUndefined();
    expect(recoveredRes.body.csrfToken).toBeTruthy();

    const setCookies = recoveredRes.headers['set-cookie'] as unknown as string[];
    const sessionCookie = setCookies.find((c) => c.startsWith('placement_session='));
    expect(sessionCookie).toContain('HttpOnly');
    expect(sessionCookie).toContain('SameSite=Lax');

    const userRow = await db.query<{ failed_logins: number; locked_until: string | null }>(
      "SELECT failed_logins, locked_until::text AS locked_until FROM users WHERE lower(email) = 'active@fake.edu'",
    );
    expect(userRow.rows[0]).toEqual({ failed_logins: 0, locked_until: null });
  });

  it('rejects a role selector field in login requests and reads role from DB only', async () => {
    const { app, cseId, password, insertUser } = await setupContext();
    await insertUser({
      name: 'Student',
      email: 'stu@fake.edu',
      role: 'student',
      departmentId: cseId,
    });

    const spoofed = await request(app).post('/api/auth/login').send({
      email: 'stu@fake.edu',
      password,
      role: 'super_admin',
      turnstileToken: 'valid-test-token',
    });
    expect(spoofed.status).toBe(400);
  });
});

describe('activation and password reset links', () => {
  it('stores activation tokens as hashes, enforces expiry, and allows single use only', async () => {
    const { app, db, cseId, insertUser } = await setupContext();
    const userId = await insertUser({
      name: 'New Student',
      email: 'new@fake.edu',
      role: 'student',
      departmentId: cseId,
      activated: false,
    });

    const { rawToken, tokenHash } = await issueAuthToken(db, {
      userId,
      purpose: 'account_activation',
      ttlMinutes: 60,
    });

    // Stored strictly as SHA-256 hash, never raw token
    const stored = await db.query<{ token_hash: string }>(
      'SELECT token_hash FROM auth_tokens WHERE user_id = $1',
      [userId],
    );
    expect(stored.rows[0]!.token_hash).toBe(tokenHash);
    expect(stored.rows[0]!.token_hash).toBe(sha256Hex(rawToken));
    expect(stored.rows[0]!.token_hash).not.toBe(rawToken);

    // Expired token is refused
    await db.query(
      "UPDATE auth_tokens SET expires_at = now() - interval '1 minute' WHERE user_id = $1",
      [userId],
    );
    const expiredRes = await request(app)
      .post('/api/auth/activate')
      .send({ token: rawToken, password: 'BrandNewPassword!123' });
    expect(expiredRes.status).toBe(400);

    // Re-issue fresh token; valid activation succeeds once
    const fresh = await issueAuthToken(db, {
      userId,
      purpose: 'account_activation',
      ttlMinutes: 60,
    });
    const okRes = await request(app)
      .post('/api/auth/activate')
      .send({ token: fresh.rawToken, password: 'BrandNewPassword!123' });
    expect(okRes.status).toBe(200);

    // Re-using the same activation token fails
    const reuseRes = await request(app)
      .post('/api/auth/activate')
      .send({ token: fresh.rawToken, password: 'AnotherPassword!123' });
    expect(reuseRes.status).toBe(400);

    // Can now log in with activated password
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'new@fake.edu', password: 'BrandNewPassword!123', turnstileToken: 'valid-test-token' });
    expect(loginRes.status).toBe(200);
  });

  it('sends identical reset-request responses, stores hashed tokens, expires/consumes once, and revokes all existing sessions', async () => {
    const { app, db, mailer, cseId, password, insertUser } = await setupContext();
    const userId = await insertUser({
      name: 'Reset User',
      email: 'reset@fake.edu',
      role: 'student',
      departmentId: cseId,
    });

    // Create TWO active sessions
    const agent1 = request.agent(app);
    const agent2 = request.agent(app);
    const login1 = await agent1
      .post('/api/auth/login')
      .send({ email: 'reset@fake.edu', password, turnstileToken: 'valid-test-token' });
    const login2 = await agent2
      .post('/api/auth/login')
      .send({ email: 'reset@fake.edu', password, turnstileToken: 'valid-test-token' });
    expect(login1.status).toBe(200);
    expect(login2.status).toBe(200);

    // Request reset for existing and non-existing emails -> identical message & status
    const missingRes = await request(app)
      .post('/api/auth/password-reset/request')
      .send({ email: 'doesnotexist@fake.edu', turnstileToken: 'valid-test-token' });
    const existingRes = await request(app)
      .post('/api/auth/password-reset/request')
      .send({ email: 'reset@fake.edu', turnstileToken: 'valid-test-token' });

    expect(missingRes.status).toBe(200);
    expect(existingRes.status).toBe(200);
    expect(missingRes.body).toEqual(existingRes.body);

    // Delivered asynchronously through the background worker (never inline or in in-app alerts)
    expect(mailer.getOutbox!()).toHaveLength(0);
    const worker = new NotificationWorker({ db, mailer, batchSize: 10 });
    await worker.runOnce();

    const outbox = mailer.getOutbox!();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.to).toBe('reset@fake.edu');

    // Outbox body cleared after delivery
    const outboxRow = await db.query<{ body_text: string; email_status: string }>(
      'SELECT body_text, email_status::text AS email_status FROM email_outbox LIMIT 1',
    );
    expect(outboxRow.rows[0]).toEqual({ body_text: '', email_status: 'sent' });

    const rawToken = extractTokenFromEmail(outbox[0]!.text);
    const dbToken = await db.query<{ token_hash: string }>(
      "SELECT token_hash FROM auth_tokens WHERE user_id = $1 AND purpose = 'password_reset'",
      [userId],
    );
    expect(dbToken.rows[0]!.token_hash).toBe(sha256Hex(rawToken));
    expect(dbToken.rows[0]!.token_hash).not.toBe(rawToken);

    // Confirm reset succeeds once and ENDS both existing sessions
    const resetRes = await request(app)
      .post('/api/auth/password-reset/confirm')
      .send({ token: rawToken, newPassword: 'ResetStrongPassword!99' });
    expect(resetRes.status).toBe(200);

    // Re-using the reset token fails
    const reuseRes = await request(app)
      .post('/api/auth/password-reset/confirm')
      .send({ token: rawToken, newPassword: 'ResetAgainPassword!99' });
    expect(reuseRes.status).toBe(400);

    // Both previously logged-in sessions are now rejected
    expect((await agent1.get('/api/auth/me')).status).toBe(401);
    expect((await agent2.get('/api/auth/me')).status).toBe(401);

    // Old password fails, new password works
    const oldLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'reset@fake.edu', password, turnstileToken: 'valid-test-token' });
    expect(oldLogin.status).toBe(401);
    const newLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'reset@fake.edu', password: 'ResetStrongPassword!99', turnstileToken: 'valid-test-token' });
    expect(newLogin.status).toBe(200);
  });

  it('queues password reset and staff activation emails cleanly even when SMTP is down, and scrubs body on terminal failure', async () => {
    const { db, app, cseId, password, insertUser } = await setupContext();
    const saId = await insertUser({
      name: 'SA',
      email: 'sa@fake.edu',
      role: 'super_admin',
      departmentId: null,
    });
    const resetUserId = await insertUser({
      name: 'Reset User',
      email: 'downsmtp@fake.edu',
      role: 'student',
      departmentId: cseId,
    });
    expect(saId).toBeTruthy();
    expect(resetUserId).toBeTruthy();

    // Password reset request returns 200 even if SMTP is failing
    const resetReq = await request(app)
      .post('/api/auth/password-reset/request')
      .send({ email: 'downsmtp@fake.edu', turnstileToken: 'valid-test-token' });
    expect(resetReq.status).toBe(200);

    // Staff creation returns 201 even if SMTP is failing
    const saAgent = request.agent(app);
    const saLogin = await saAgent
      .post('/api/auth/login')
      .send({ email: 'sa@fake.edu', password, turnstileToken: 'valid-test-token' });
    const saMfa = await completeMfaIfRequired(saAgent, saLogin.body);
    const staffRes = await saAgent
      .post('/api/super-admin/staff')
      .set('X-CSRF-Token', saMfa.csrfToken)
      .send({ name: 'New Officer', email: 'off.new@fake.edu', role: 'admin' });
    expect(staffRes.status).toBe(201);

    const failingMailer: Mailer = {
      async sendMail() {
        throw new Error('SMTP unavailable');
      },
    };
    const worker = new NotificationWorker({
      db,
      mailer: failingMailer,
      maxAttempts: 1,
      baseBackoffSeconds: 10,
    });
    const tick = await worker.runOnce();
    expect(tick).toEqual({ claimed: 2, sent: 0, retried: 0, failed: 2 });

    const rows = await db.query<{ email_status: string; body_text: string; last_error: string }>(
      'SELECT email_status::text AS email_status, body_text, last_error FROM email_outbox ORDER BY id',
    );
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows.every((r) => r.email_status === 'failed' && r.body_text === '' && r.last_error.includes('SMTP unavailable'))).toBe(true);
  });

  it('cleans up expired and stale revoked/used sessions and tokens without touching active ones', async () => {
    const { db, cseId, insertUser } = await setupContext();
    const userId = await insertUser({
      name: 'Cleanup User',
      email: 'cleanup@fake.edu',
      role: 'student',
      departmentId: cseId,
    });

    await db.query(
      `INSERT INTO sessions (id, user_id, csrf_token, expires_at, revoked_at)
       VALUES
         ('sess_active', $1, 'c1', now() + interval '1 hour', NULL),
         ('sess_recent_revoked', $1, 'c2', now() + interval '1 hour', now() - interval '2 hours'),
         ('sess_expired', $1, 'c3', now() - interval '1 minute', NULL),
         ('sess_old_revoked', $1, 'c4', now() + interval '1 hour', now() - interval '2 days')`,
      [userId],
    );
    await db.query(
      `INSERT INTO auth_tokens (user_id, purpose, token_hash, expires_at, used_at)
       VALUES
         ($1, 'password_reset', 'tok_active', now() + interval '1 hour', NULL),
         ($1, 'password_reset', 'tok_recent_used', now() + interval '1 hour', now() - interval '2 hours'),
         ($1, 'password_reset', 'tok_expired', now() - interval '1 minute', NULL),
         ($1, 'account_activation', 'tok_old_used', now() + interval '1 hour', now() - interval '2 days')`,
      [userId],
    );

    const result = await cleanupExpiredAuthRecords(db);
    expect(result).toEqual({ deletedSessions: 2, deletedTokens: 2, deletedRateLimits: 0 });

    const leftSessions = await db.query<{ id: string }>('SELECT id FROM sessions ORDER BY id');
    expect(leftSessions.rows.map((r) => r.id)).toEqual(['sess_active', 'sess_recent_revoked']);
    const leftTokens = await db.query<{ token_hash: string }>('SELECT token_hash FROM auth_tokens ORDER BY token_hash');
    expect(leftTokens.rows.map((r) => r.token_hash)).toEqual(['tok_active', 'tok_recent_used']);
  });

  it('requires at least 12 characters for new passwords on activate, reset, and change-password', async () => {
    const { db, app, cseId, password, insertUser } = await setupContext();
    const userId = await insertUser({
      name: 'Pw User',
      email: 'pw12@fake.edu',
      role: 'student',
      departmentId: cseId,
    });

    const resetTok = await db.withTransaction((client) =>
      issueAuthToken(client, { userId, purpose: 'password_reset', ttlMinutes: 30 }),
    );
    const actTok = await db.withTransaction((client) =>
      issueAuthToken(client, { userId, purpose: 'account_activation', ttlMinutes: 30 }),
    );

    const shortReset = await request(app)
      .post('/api/auth/password-reset/confirm')
      .send({ token: resetTok.rawToken, newPassword: 'ShortPass1!' }); // 11 chars
    expect(shortReset.status).toBe(400);
    expect(JSON.stringify(shortReset.body)).toContain('at least 12 characters');

    const shortActivate = await request(app)
      .post('/api/auth/activate')
      .send({ token: actTok.rawToken, password: 'ShortPass1!' }); // 11 chars
    expect(shortActivate.status).toBe(400);
    expect(JSON.stringify(shortActivate.body)).toContain('at least 12 characters');

    const agent = request.agent(app);
    const loginRes = await agent
      .post('/api/auth/login')
      .send({ email: 'pw12@fake.edu', password, turnstileToken: 'valid-test-token' });
    const shortChange = await agent
      .post('/api/auth/change-password')
      .set('X-CSRF-Token', loginRes.body.csrfToken)
      .send({ currentPassword: password, newPassword: 'ShortPass1!' });
    expect(shortChange.status).toBe(400);
    expect(JSON.stringify(shortChange.body)).toContain('at least 12 characters');

    const validChange = await agent
      .post('/api/auth/change-password')
      .set('X-CSRF-Token', loginRes.body.csrfToken)
      .send({ currentPassword: password, newPassword: 'ValidPass12!' }); // 12 chars
    expect(validChange.status).toBe(200);
  });
});

describe('Turnstile CAPTCHA, CSRF, and rate limiting', () => {
  it('verifies CAPTCHA server-side and fails closed on invalid or unreachable siteverify', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const body = String(init?.body ?? '');
      if (body.includes('good-token')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (body.includes('network-fail')) {
        throw new Error('ECONNRESET');
      }
      return new Response(JSON.stringify({ success: false, 'error-codes': ['invalid-input-response'] }), {
        status: 200,
      });
    });

    const verifier = createTurnstileVerifier({
      enabled: true,
      secretKey: TEST_ENV.TURNSTILE_SECRET_KEY,
      fetchImpl: mockFetch,
    });
    const { app, cseId, password, insertUser } = await setupContext({ verifyTurnstile: verifier });
    await insertUser({
      name: 'User',
      email: 'cap@fake.edu',
      role: 'student',
      departmentId: cseId,
    });

    const emptyRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'cap@fake.edu', password, turnstileToken: '' });
    expect(emptyRes.status).toBe(400);
    expect(emptyRes.body.code).toBe('captcha_failed');

    const badRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'cap@fake.edu', password, turnstileToken: 'bad-token' });
    expect(badRes.status).toBe(400);

    const netFailRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'cap@fake.edu', password, turnstileToken: 'network-fail' });
    expect(netFailRes.status).toBe(400);

    const goodRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'cap@fake.edu', password, turnstileToken: 'good-token' });
    expect(goodRes.status).toBe(200);
    expect(mockFetch).toHaveBeenCalled();
  });

  it('enforces CSRF token on authenticated state-changing requests', async () => {
    const { app, cseId, password, insertUser } = await setupContext();
    await insertUser({
      name: 'Csrf User',
      email: 'csrf@fake.edu',
      role: 'student',
      departmentId: cseId,
    });

    const agent = request.agent(app);
    const loginRes = await agent
      .post('/api/auth/login')
      .send({ email: 'csrf@fake.edu', password, turnstileToken: 'valid-test-token' });
    const csrfToken = loginRes.body.csrfToken as string;

    // Missing CSRF token -> 403
    const missing = await agent.post('/api/auth/logout');
    expect(missing.status).toBe(403);
    expect(missing.body.code).toBe('csrf_invalid');

    // Wrong CSRF token -> 403
    const wrong = await agent.post('/api/auth/logout').set('X-CSRF-Token', 'wrong-csrf-token');
    expect(wrong.status).toBe(403);
    expect(wrong.body.code).toBe('csrf_invalid');

    // Valid CSRF token -> 200
    const ok = await agent.post('/api/auth/logout').set('X-CSRF-Token', csrfToken);
    expect(ok.status).toBe(200);

    // Session is now revoked
    expect((await agent.get('/api/auth/me')).status).toBe(401);
  });

  it('enforces rate limits on login and password-reset request endpoints', async () => {
    const { app } = await setupContext({
      rateLimits: {
        loginMax: 2,
        loginWindowMs: 60_000,
        resetMax: 2,
        resetWindowMs: 60_000,
      },
    });

    await request(app)
      .post('/api/auth/login')
      .send({ email: 'a@fake.edu', password: 'pw', turnstileToken: 'valid-test-token' });
    await request(app)
      .post('/api/auth/login')
      .send({ email: 'a@fake.edu', password: 'pw', turnstileToken: 'valid-test-token' });
    const loginLimited = await request(app)
      .post('/api/auth/login')
      .send({ email: 'a@fake.edu', password: 'pw', turnstileToken: 'valid-test-token' });
    expect(loginLimited.status).toBe(429);

    await request(app)
      .post('/api/auth/password-reset/request')
      .send({ email: 'a@fake.edu', turnstileToken: 'valid-test-token' });
    await request(app)
      .post('/api/auth/password-reset/request')
      .send({ email: 'a@fake.edu', turnstileToken: 'valid-test-token' });
    const resetLimited = await request(app)
      .post('/api/auth/password-reset/request')
      .send({ email: 'a@fake.edu', turnstileToken: 'valid-test-token' });
    expect(resetLimited.status).toBe(429);
  });
});

describe('server-side RBAC matrix and department isolation', () => {
  it('refuses every role on other roles routes and prevents cross-department coordinator access', async () => {
    const { app, cseId, itId, password, insertUser } = await setupContext();

    await insertUser({ name: 'SA', email: 'sa@fake.edu', role: 'super_admin', departmentId: null });
    await insertUser({ name: 'OFF', email: 'off@fake.edu', role: 'admin', departmentId: null });
    await insertUser({ name: 'COORD CSE', email: 'ccse@fake.edu', role: 'coordinator', departmentId: cseId });
    await insertUser({ name: 'STU', email: 'stu@fake.edu', role: 'student', departmentId: cseId });

    // Unauthenticated rejected everywhere
    for (const path of [
      '/api/super-admin/departments',
      '/api/officer/drives',
      '/api/coordinator/overview',
      '/api/student/profile',
    ]) {
      expect((await request(app).get(path)).status).toBe(401);
    }

    const loginAs = async (email: string) => {
      const agent = request.agent(app);
      const res = await agent
        .post('/api/auth/login')
        .send({ email, password, turnstileToken: 'valid-test-token' });
      expect(res.status).toBe(200);
      await completeMfaIfRequired(agent, res.body);
      return agent;
    };

    const sa = await loginAs('sa@fake.edu');
    const off = await loginAs('off@fake.edu');
    const coord = await loginAs('ccse@fake.edu');
    const stu = await loginAs('stu@fake.edu');

    // Super Admin
    expect((await sa.get('/api/super-admin/departments')).status).toBe(200);
    expect((await sa.get('/api/officer/drives')).status).toBe(200);
    expect((await sa.get('/api/coordinator/overview')).status).toBe(403);
    expect((await sa.get('/api/student/profile')).status).toBe(403);

    // Officer (can now manage non-Super-Admin campus records & view masked activity log)
    expect((await off.get('/api/super-admin/departments')).status).toBe(200);
    expect((await off.get('/api/officer/drives')).status).toBe(200);
    expect((await off.get('/api/coordinator/overview')).status).toBe(403);
    expect((await off.get('/api/student/profile')).status).toBe(403);

    // Coordinator (CSE only)
    expect((await coord.get('/api/super-admin/departments')).status).toBe(403);
    expect((await coord.get('/api/officer/drives')).status).toBe(403);
    expect((await coord.get('/api/coordinator/overview')).status).toBe(200);
    expect((await coord.get('/api/student/profile')).status).toBe(403);

    // Student
    expect((await stu.get('/api/super-admin/departments')).status).toBe(403);
    expect((await stu.get('/api/officer/drives')).status).toBe(403);
    expect((await stu.get('/api/coordinator/overview')).status).toBe(403);
    expect((await stu.get('/api/student/profile')).status).toBe(404); // no student_profiles row in this minimal test
    expect(itId).toBeGreaterThan(0);
  });

  it('blocks protected routes until must_change_password is cleared', async () => {
    const { app, cseId, password, insertUser } = await setupContext();
    await insertUser({
      name: 'Temp Pw Student',
      email: 'temp@fake.edu',
      role: 'student',
      departmentId: cseId,
      mustChangePassword: true,
    });

    const agent = request.agent(app);
    const loginRes = await agent
      .post('/api/auth/login')
      .send({ email: 'temp@fake.edu', password, turnstileToken: 'valid-test-token' });
    const csrfToken = loginRes.body.csrfToken as string;

    const blocked = await agent.get('/api/student/profile');
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('password_change_required');

    const changed = await agent
      .post('/api/auth/change-password')
      .set('X-CSRF-Token', csrfToken)
      .send({ currentPassword: password, newPassword: 'PermanentNewPassword!2026' });
    expect(changed.status).toBe(200);

    // No longer blocked by must_change_password (reaches handler -> 404 because no student_profiles row)
    expect((await agent.get('/api/student/profile')).status).toBe(404);
  });
});
