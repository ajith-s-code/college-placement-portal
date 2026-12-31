import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from '../src/app.js';
import {
  assertLocalDatabaseUrl,
  assertServerReportsLocal,
  changeSuperAdminEmail,
  createDatabaseBackup,
  preflightSuperAdminEmailChange,
} from '../src/auth/adminEmail.js';
import { hashPassword, sha256Hex } from '../src/auth/crypto.js';
import { createSession } from '../src/auth/sessions.js';
import { issueAuthToken } from '../src/auth/tokens.js';
import type { DbPool } from '../src/db/types.js';
import { createMailer } from '../src/mail/mailer.js';
import { TEST_MFA_KEY, completeMfaIfRequired, generateTotpCode } from './helpers/mfa.js';
import { createMigratedTestDb } from './helpers/testDb.js';

const openDbs: DbPool[] = [];
const tempDirs: string[] = [];

async function setupWorld() {
  const db = await createMigratedTestDb();
  openDbs.push(db);
  const mailer = createMailer({ mode: 'memory', from: 'Test <noreply@example.edu>' });
  const env: CreateAppOptions['env'] = {
    APP_BASE_URL: 'http://localhost:5173',
    TRUST_PROXY: false,
    SESSION_COOKIE_NAME: 'placement_session',
    SESSION_COOKIE_SECURE: false,
    SESSION_TTL_HOURS: 24,
    CSRF_COOKIE_NAME: 'placement_csrf',
    MAX_FAILED_LOGINS: 5,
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
    DEMO_MODE: false,
    DEMO_OFFICER_EMAIL: 'officer1@campus-fake.edu',
    MFA_ENCRYPTION_KEY: TEST_MFA_KEY,
  };

  const app = createApp({
    db,
    env,
    mailer,
    verifyTurnstile: async () => ({ success: true }),
    rateLimits: { loginMax: 200, resetMax: 200, tokenMax: 200, apiMax: 2000 },
  });

  const csId = (
    await db.query<{ id: number }>(
      "INSERT INTO departments (code, name, stream) VALUES ('U-CS', 'B.Sc. Computer Science (Unaided)', 'unaided') RETURNING id",
    )
  ).rows[0]!.id;

  const password = 'ValidFakePassword!2026';
  const pwHash = await hashPassword(password);

  const mkUser = async (
    name: string,
    email: string,
    role: 'super_admin' | 'admin' | 'coordinator' | 'student',
    departmentId: number | null,
  ) =>
    (
      await db.query<{ id: string }>(
        `INSERT INTO users (name, email, password_hash, role, department_id, must_change_password, is_active, activated_at)
         VALUES ($1, $2, $3, $4::user_role, $5, FALSE, TRUE, now())
         RETURNING id::text AS id`,
        [name, email, pwHash, role, departmentId],
      )
    ).rows[0]!.id;

  const saId = await mkUser('Root Admin', 'old.sa@fake.edu', 'super_admin', null);
  const officerId = await mkUser('Officer One', 'officer@fake.edu', 'admin', null);
  const coordId = await mkUser('CS Coord', 'coord@fake.edu', 'coordinator', csId);
  const studentId = await mkUser('Student A', 'student@fake.edu', 'student', csId);

  const login = async (email: string, secret?: string, stepOffset = 0) => {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/login').send({ email, password, turnstileToken: 'ok' });
    if (res.status !== 200) return { status: res.status, agent, csrf: '', secretBase32: undefined, recoveryCodes: [] as string[] };
    const mfa = await completeMfaIfRequired(agent, res.body, secret, stepOffset);
    return {
      status: 200,
      agent,
      csrf: mfa.csrfToken,
      secretBase32: mfa.secretBase32,
      recoveryCodes: mfa.recoveryCodes ?? [],
    };
  };

  return { db, app, password, saId, officerId, coordId, studentId, login };
}

afterEach(async () => {
  while (openDbs.length > 0) {
    await openDbs.pop()!.close();
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('admin:change-email', () => {
  it('allows only local database URLs and refuses remote, production, Vercel, and demo environments', () => {
    const ok1 = assertLocalDatabaseUrl('postgresql://u:p@localhost:5432/placement_portal_dev', {
      NODE_ENV: 'development',
    });
    expect(ok1.host).toBe('localhost');
    expect(ok1.database).toBe('placement_portal_dev');

    const ok2 = assertLocalDatabaseUrl('postgres://u:p@127.0.0.1:5432/placement_portal_test', {});
    expect(ok2.host).toBe('127.0.0.1');

    const ok3 = assertLocalDatabaseUrl('postgresql://u:p@[::1]:5432/placement_portal_dev', {});
    expect(ok3.host).toBe('::1');

    // Remote hosts rejected without printing credentials.
    expect(() =>
      assertLocalDatabaseUrl('postgresql://secretuser:secretpass@ep-cool-123.neon.tech/neondb', {}),
    ).toThrow(/not local/i);
    try {
      assertLocalDatabaseUrl('postgresql://secretuser:secretpass@db.example.com/prod', {});
    } catch (err) {
      expect(String(err)).not.toContain('secretpass');
      expect(String(err)).not.toContain('secretuser');
    }

    expect(() =>
      assertLocalDatabaseUrl('postgresql://u:p@localhost:5432/db', { NODE_ENV: 'production' }),
    ).toThrow(/NODE_ENV=production/);
    expect(() =>
      assertLocalDatabaseUrl('postgresql://u:p@localhost:5432/db', { VERCEL: '1' }),
    ).toThrow(/Vercel/i);
    expect(() =>
      assertLocalDatabaseUrl('postgresql://u:p@localhost:5432/db', { DEMO_MODE: 'true' }),
    ).toThrow(/DEMO_MODE/);
    expect(() => assertLocalDatabaseUrl('https://localhost/db', {})).toThrow(/protocol/i);
  });

  it('refuses non-Super-Admin accounts, unknown accounts, identical email, and emails already in use', async () => {
    const w = await setupWorld();

    await expect(
      preflightSuperAdminEmailChange(w.db, 'missing@fake.edu', 'new.sa@fake.edu'),
    ).rejects.toThrow(/No active Super Admin/i);

    for (const nonSaEmail of ['officer@fake.edu', 'coord@fake.edu', 'student@fake.edu']) {
      await expect(
        preflightSuperAdminEmailChange(w.db, nonSaEmail, 'new.sa@fake.edu'),
      ).rejects.toThrow(/only works for an existing Super Admin/i);
    }

    await expect(
      preflightSuperAdminEmailChange(w.db, 'old.sa@fake.edu', 'OLD.SA@fake.edu'),
    ).rejects.toThrow(/must be different/i);

    await expect(
      changeSuperAdminEmail(w.db, { oldEmail: 'old.sa@fake.edu', newEmail: 'OFFICER@FAKE.EDU' }),
    ).rejects.toThrow(/already in use/i);

    await expect(
      changeSuperAdminEmail(w.db, { oldEmail: 'officer@fake.edu', newEmail: 'new.off@fake.edu' }),
    ).rejects.toThrow(/only works for an existing Super Admin/i);
  });

  it('changes Super Admin email while preserving password, MFA, and recovery codes; ends sessions, cancels links, and logs privately', async () => {
    const w = await setupWorld();
    const sa = await w.login('old.sa@fake.edu');
    expect(sa.status).toBe(200);
    expect(sa.secretBase32).toBeDefined();
    expect(sa.recoveryCodes).toHaveLength(10);

    const off = await w.login('officer@fake.edu');
    expect(off.status).toBe(200);

    // Extra session + reset token + activation token + pending email change request.
    await createSession(w.db, {
      userId: w.saId,
      ttlHours: 2,
      userAgent: 'extra',
      ipAddress: '127.0.0.1',
    });
    const resetTok = await issueAuthToken(w.db, {
      userId: w.saId,
      purpose: 'password_reset',
      ttlMinutes: 60,
    });
    const actTok = await issueAuthToken(w.db, {
      userId: w.saId,
      purpose: 'account_activation',
      ttlMinutes: 60,
    });
    await w.db.query(
      `INSERT INTO email_change_requests (user_id, new_email, token_hash, expires_at)
       VALUES ($1, 'pending@fake.edu', $2, now() + interval '1 hour')`,
      [w.saId, sha256Hex('pending-email-token')],
    );

    const beforeUser = (
      await w.db.query<{
        password_hash: string;
        activated_at: string;
        must_change_password: boolean;
        mfa_enabled: boolean;
        mfa_secret_encrypted: string;
      }>(
        `SELECT password_hash, activated_at::text AS activated_at, must_change_password,
                mfa_enabled, mfa_secret_encrypted
         FROM users WHERE id = $1`,
        [w.saId],
      )
    ).rows[0]!;
    const beforeCodes = (
      await w.db.query<{ code_hash: string }>(
        'SELECT code_hash FROM mfa_recovery_codes WHERE user_id = $1 ORDER BY id ASC',
        [w.saId],
      )
    ).rows.map((r) => r.code_hash);

    const result = await changeSuperAdminEmail(w.db, {
      oldEmail: 'old.sa@fake.edu',
      newEmail: 'NEW.SA@FAKE.EDU',
      backupFile: 'test_backup.dump',
    });
    expect(result.oldEmail).toBe('old.sa@fake.edu');
    expect(result.newEmail).toBe('new.sa@fake.edu');
    expect(result.revokedSessions).toBe(2);
    expect(result.cancelledTokens).toBe(2);
    expect(result.cancelledEmailRequests).toBe(1);

    // Password, activation state, MFA secret, and all 10 recovery codes are untouched.
    const afterUser = (
      await w.db.query<typeof beforeUser>(
        `SELECT password_hash, activated_at::text AS activated_at, must_change_password,
                mfa_enabled, mfa_secret_encrypted
         FROM users WHERE id = $1`,
        [w.saId],
      )
    ).rows[0]!;
    expect(afterUser).toEqual(beforeUser);
    const afterCodes = (
      await w.db.query<{ code_hash: string }>(
        'SELECT code_hash FROM mfa_recovery_codes WHERE user_id = $1 ORDER BY id ASC',
        [w.saId],
      )
    ).rows.map((r) => r.code_hash);
    expect(afterCodes).toEqual(beforeCodes);

    // Existing session ended and old links are deleted/unusable.
    expect((await sa.agent.get('/api/super-admin/staff')).status).toBe(401);
    const tokCount = Number(
      (
        await w.db.query<{ cnt: string }>(
          'SELECT count(*)::text AS cnt FROM auth_tokens WHERE token_hash = ANY($1::text[])',
          [[resetTok.tokenHash, actTok.tokenHash]],
        )
      ).rows[0]!.cnt,
    );
    expect(tokCount).toBe(0);

    // Old email cannot sign in; new email signs in with the SAME password + SAME TOTP authenticator.
    const oldLogin = await w.login('old.sa@fake.edu');
    expect(oldLogin.status).toBe(401);

    const newAgent = request.agent(w.app);
    const newPwRes = await newAgent
      .post('/api/auth/login')
      .send({ email: 'new.sa@fake.edu', password: w.password, turnstileToken: 'ok' });
    expect(newPwRes.status).toBe(200);
    expect(newPwRes.body.mfaRequired).toBe(true);
    expect(newPwRes.body.mfaEnrolled).toBe(true);
    const nextCode = generateTotpCode(sa.secretBase32!, 'old.sa@fake.edu', 1);
    const mfaRes = await newAgent
      .post('/api/auth/mfa/verify')
      .set('X-CSRF-Token', newPwRes.body.csrfToken)
      .send({ code: nextCode });
    expect(mfaRes.status).toBe(200);

    // Audit log is visible to Super Admin and completely hidden from Placement Officer.
    const saLogs = await newAgent.get('/api/super-admin/audit-logs?limit=20');
    expect(saLogs.status).toBe(200);
    expect(
      (saLogs.body.items as Array<{ action: string }>).some(
        (l) => l.action === 'super_admin.email_changed_cli',
      ),
    ).toBe(true);

    const offLogs = await off.agent.get('/api/super-admin/audit-logs?limit=20');
    expect(offLogs.status).toBe(200);
    const serialized = JSON.stringify(offLogs.body.items);
    expect(serialized).not.toContain('old.sa@fake.edu');
    expect(serialized).not.toContain('new.sa@fake.edu');
    expect(serialized).not.toContain('super_admin.email_changed_cli');
  });

  it('creates a non-empty local pg_dump backup and refuses remote DBs in the CLI script', async () => {
    const testDbUrl = process.env.TEST_DATABASE_URL;
    if (!testDbUrl) return;

    const w = await setupWorld();
    await expect(assertServerReportsLocal(w.db)).resolves.toBeUndefined();

    const conn = assertLocalDatabaseUrl(testDbUrl, { NODE_ENV: 'test' });
    const tmpDir = mkdtempSync(join(tmpdir(), 'admin-email-backup-'));
    tempDirs.push(tmpDir);
    const backup = createDatabaseBackup(conn, tmpDir, 'test_backup');
    expect(existsSync(backup.filePath)).toBe(true);
    expect(statSync(backup.filePath).size).toBeGreaterThan(0);

    // CLI refuses a remote URL immediately before touching anything.
    const remoteCli = spawnSync(
      process.execPath,
      [resolve(process.cwd(), '..', 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/scripts/change-admin-email.ts'],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          DATABASE_URL: 'postgresql://u:p@remote.example.com:5432/prod',
          NODE_ENV: 'development',
        },
        encoding: 'utf8',
      },
    );
    expect(remoteCli.status).not.toBe(0);
    expect(remoteCli.stderr).toMatch(/not local/i);
  });
});
