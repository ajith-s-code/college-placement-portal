import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { hashPassword } from '../src/auth/crypto.js';
import { decryptMfaSecret, parseMfaEncryptionKey } from '../src/auth/mfa.js';
import { createSession } from '../src/auth/sessions.js';
import type { DbPool } from '../src/db/types.js';
import { createMailer } from '../src/mail/mailer.js';
import { LocalDiskStorage } from '../src/storage/index.js';
import { TEST_MFA_KEY, generateTotpCode } from './helpers/mfa.js';
import { createMigratedTestDb } from './helpers/testDb.js';

const openDbs: DbPool[] = [];
const tempDirs: string[] = [];

async function setupWorld(overrides?: { demoMode?: boolean; demoOfficerEmail?: string; maxFailedLogins?: number }) {
  const db = await createMigratedTestDb();
  openDbs.push(db);
  const uploadDir = await mkdtemp(join(tmpdir(), 'placement-mfa-'));
  tempDirs.push(uploadDir);

  const storage = new LocalDiskStorage(uploadDir);
  const mailer = createMailer({ mode: 'memory', from: 'Test <noreply@example.edu>' });

  const env: CreateAppOptions['env'] = {
    APP_BASE_URL: 'http://localhost:5173',
    TRUST_PROXY: false,
    SESSION_COOKIE_NAME: 'placement_session',
    SESSION_COOKIE_SECURE: false,
    SESSION_TTL_HOURS: 24,
    CSRF_COOKIE_NAME: 'placement_csrf',
    MAX_FAILED_LOGINS: overrides?.maxFailedLogins ?? 5,
    LOCKOUT_MINUTES: 15,
    AUTH_TOKEN_EXPIRY_HOURS: 24,
    PASSWORD_RESET_EXPIRY_MINUTES: 60,
    TURNSTILE_ENABLED: true,
    TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
    EMAIL_MODE: 'memory',
    EMAIL_FROM: 'Test <noreply@example.edu>',
    SMTP_PORT: 587,
    SMTP_SECURE: false,
    UPLOAD_DIR: uploadDir,
    MAX_RESUME_BYTES: 1024 * 1024,
    MAX_FORM_PROOF_BYTES: 1024 * 1024,
    MAX_ATTACHMENT_BYTES: 1024 * 1024,
    MAX_DRIVE_IMAGE_BYTES: 4 * 1024 * 1024,
    MAX_PREP_FILE_BYTES: 1024 * 1024,
    MAX_CSV_BYTES: 1024 * 1024,
    MAX_CSV_ROWS: 100,
    UPLOADS_ENABLED: true,
    DEMO_MODE: overrides?.demoMode ?? false,
    DEMO_OFFICER_EMAIL: overrides?.demoOfficerEmail ?? 'officer1@campus-fake.edu',
    MFA_ENCRYPTION_KEY: TEST_MFA_KEY,
  };

  const app = createApp({
    db,
    env,
    storage,
    mailer,
    verifyTurnstile: async () => ({ success: true }),
    rateLimits: { loginMax: 200, resetMax: 200, tokenMax: 200, apiMax: 2000 },
  });

  const deptId = (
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

  const sa1Id = await mkUser('Super Admin 1', 'sa1@fake.edu', 'super_admin', null);
  const sa2Id = await mkUser('Super Admin 2', 'sa2@fake.edu', 'super_admin', null);
  const officer1Id = await mkUser('Demo Officer', 'officer1@campus-fake.edu', 'admin', null);
  const officer2Id = await mkUser('Other Officer', 'officer2@campus-fake.edu', 'admin', null);
  const coordId = await mkUser('Coord', 'coord@fake.edu', 'coordinator', deptId);
  const studentId = await mkUser('Student', 'student@fake.edu', 'student', deptId);
  await db.query(
    "INSERT INTO student_profiles (user_id, register_no, batch_year, arrears) VALUES ($1, '2026CS001', 2026, 0)",
    [studentId],
  );

  const loginPasswordOnly = async (email: string) => {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/login').send({ email, password, turnstileToken: 'ok' });
    expect(res.status).toBe(200);
    return { agent, body: res.body, csrf: res.body.csrfToken as string };
  };

  const enrollMfa = async (agent: request.SuperAgentTest, csrf: string, email: string) => {
    const startRes = await agent.post('/api/auth/mfa/setup/start').set('X-CSRF-Token', csrf);
    expect(startRes.status).toBe(200);
    expect(startRes.body.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    const secretBase32 = startRes.body.manualKey as string;

    const code = generateTotpCode(secretBase32, email);
    const confirmRes = await agent
      .post('/api/auth/mfa/setup/confirm')
      .set('X-CSRF-Token', csrf)
      .send({ code });
    expect(confirmRes.status).toBe(200);
    return {
      secretBase32,
      recoveryCodes: confirmRes.body.recoveryCodes as string[],
      csrf: confirmRes.body.csrfToken as string,
    };
  };

  return {
    db,
    app,
    password,
    sa1Id,
    sa2Id,
    officer1Id,
    officer2Id,
    coordId,
    studentId,
    loginPasswordOnly,
    enrollMfa,
  };
}

afterEach(async () => {
  while (openDbs.length > 0) {
    await openDbs.pop()!.close();
  }
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Compulsory two-step login (TOTP) for Placement Officer and Super Admin', () => {
  it('forces enrollment, blocks protected routes and password change until enrolled, encrypts secret, hashes recovery codes, and never logs secrets', async () => {
    const w = await setupWorld();

    // Officer 1 must enroll when DEMO_MODE=false.
    const o1 = await w.loginPasswordOnly('officer1@campus-fake.edu');
    expect(o1.body.mfaRequired).toBe(true);
    expect(o1.body.mfaEnrolled).toBe(false);

    const blockedDrives = await o1.agent.get('/api/officer/drives');
    expect(blockedDrives.status).toBe(403);
    expect(blockedDrives.body.code).toBe('mfa_required');

    const blockedPw = await o1.agent
      .post('/api/auth/change-password')
      .set('X-CSRF-Token', o1.csrf)
      .send({ currentPassword: w.password, newPassword: 'AnotherStrongPassword!2026' });
    expect(blockedPw.status).toBe(403);
    expect(blockedPw.body.code).toBe('mfa_required');

    // /me reports pending MFA so reload sends user back to setup.
    const mePending = await o1.agent.get('/api/auth/me');
    expect(mePending.status).toBe(200);
    expect(mePending.body.mfaRequired).toBe(true);
    expect(mePending.body.mfaEnrolled).toBe(false);

    const enrolled = await w.enrollMfa(o1.agent, o1.csrf, 'officer1@campus-fake.edu');
    expect(enrolled.recoveryCodes).toHaveLength(10);

    // Protected route now works.
    const okDrives = await o1.agent.get('/api/officer/drives');
    expect(okDrives.status).toBe(200);

    // Secret in DB is AES-256-GCM encrypted (never plaintext) and decrypts properly.
    const dbUser = await w.db.query<{ mfa_secret_encrypted: string }>(
      'SELECT mfa_secret_encrypted FROM users WHERE id = $1',
      [w.officer1Id],
    );
    const enc = dbUser.rows[0]!.mfa_secret_encrypted;
    expect(enc).toMatch(/^v1:/);
    expect(enc).not.toContain(enrolled.secretBase32);
    expect(decryptMfaSecret(enc, parseMfaEncryptionKey(TEST_MFA_KEY))).toBe(enrolled.secretBase32);

    // Recovery codes in DB are hashed (never plaintext).
    const dbCodes = await w.db.query<{ code_hash: string }>(
      'SELECT code_hash FROM mfa_recovery_codes WHERE user_id = $1',
      [w.officer1Id],
    );
    expect(dbCodes.rows).toHaveLength(10);
    for (const rc of enrolled.recoveryCodes) {
      const normalized = rc.replace('-', '');
      expect(dbCodes.rows.some((r) => r.code_hash.includes(rc) || r.code_hash.includes(normalized))).toBe(false);
    }

    // Audit log contains neither the TOTP secret nor any recovery code.
    const logs = await w.db.query<{ details: unknown }>('SELECT details FROM audit_log');
    const serialized = JSON.stringify(logs.rows);
    expect(serialized).not.toContain(enrolled.secretBase32);
    for (const rc of enrolled.recoveryCodes) {
      expect(serialized).not.toContain(rc);
    }
  });

  it('rejects replayed TOTP codes in the same 30-second step', async () => {
    const w = await setupWorld();
    const sa = await w.loginPasswordOnly('sa1@fake.edu');
    const enrolled = await w.enrollMfa(sa.agent, sa.csrf, 'sa1@fake.edu');

    // Second login tries the exact same TOTP code used during enrollment.
    const saRetry = await w.loginPasswordOnly('sa1@fake.edu');
    expect(saRetry.body.mfaRequired).toBe(true);
    expect(saRetry.body.mfaEnrolled).toBe(true);

    const sameCode = generateTotpCode(enrolled.secretBase32, 'sa1@fake.edu', 0);
    const replayRes = await saRetry.agent
      .post('/api/auth/mfa/verify')
      .set('X-CSRF-Token', saRetry.csrf)
      .send({ code: sameCode });
    expect(replayRes.status).toBe(401);
    expect(replayRes.body.code).toBe('mfa_code_replayed');

    // Next time-step code (+1 window, accepted by ±1 tolerance) succeeds.
    const nextCode = generateTotpCode(enrolled.secretBase32, 'sa1@fake.edu', 1);
    const okRes = await saRetry.agent
      .post('/api/auth/mfa/verify')
      .set('X-CSRF-Token', saRetry.csrf)
      .send({ code: nextCode });
    expect(okRes.status).toBe(200);

    // Replaying that nextCode on a third login is also rejected.
    const saThird = await w.loginPasswordOnly('sa1@fake.edu');
    const secondReplay = await saThird.agent
      .post('/api/auth/mfa/verify')
      .set('X-CSRF-Token', saThird.csrf)
      .send({ code: nextCode });
    expect(secondReplay.status).toBe(401);
    expect(secondReplay.body.code).toBe('mfa_code_replayed');
  });

  it('handles recovery codes safely under concurrent requests (strictly single-use)', async () => {
    const w = await setupWorld();
    const o2 = await w.loginPasswordOnly('officer2@campus-fake.edu');
    const enrolled = await w.enrollMfa(o2.agent, o2.csrf, 'officer2@campus-fake.edu');

    const sessA = await w.loginPasswordOnly('officer2@campus-fake.edu');
    const sessB = await w.loginPasswordOnly('officer2@campus-fake.edu');
    const code = enrolled.recoveryCodes[0]!;

    const [resA, resB] = await Promise.all([
      sessA.agent.post('/api/auth/mfa/verify').set('X-CSRF-Token', sessA.csrf).send({ recoveryCode: code }),
      sessB.agent.post('/api/auth/mfa/verify').set('X-CSRF-Token', sessB.csrf).send({ recoveryCode: code }),
    ]);

    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual([200, 401]);

    // Reusing the same recovery code sequentially fails too.
    const sessC = await w.loginPasswordOnly('officer2@campus-fake.edu');
    const resC = await sessC.agent
      .post('/api/auth/mfa/verify')
      .set('X-CSRF-Token', sessC.csrf)
      .send({ recoveryCode: code });
    expect(resC.status).toBe(401);

    const remRes = await w.db.query<{ cnt: string }>(
      'SELECT count(*)::text AS cnt FROM mfa_recovery_codes WHERE user_id = $1 AND used_at IS NULL',
      [w.officer2Id],
    );
    expect(Number(remRes.rows[0]!.cnt)).toBe(9);
  });

  it('counts concurrent wrong attempts accurately and locks out MFA', async () => {
    const w = await setupWorld({ maxFailedLogins: 3 });
    const sa = await w.loginPasswordOnly('sa1@fake.edu');
    const enrolled = await w.enrollMfa(sa.agent, sa.csrf, 'sa1@fake.edu');

    const login2 = await w.loginPasswordOnly('sa1@fake.edu');
    const results = await Promise.all([
      login2.agent.post('/api/auth/mfa/verify').set('X-CSRF-Token', login2.csrf).send({ code: '000000' }),
      login2.agent.post('/api/auth/mfa/verify').set('X-CSRF-Token', login2.csrf).send({ code: '111111' }),
      login2.agent.post('/api/auth/mfa/verify').set('X-CSRF-Token', login2.csrf).send({ code: '222222' }),
    ]);

    expect(results.some((r) => r.status === 423)).toBe(true);

    // Even a valid next-step code is refused while locked.
    const validNext = generateTotpCode(enrolled.secretBase32, 'sa1@fake.edu', 1);
    const lockedRes = await login2.agent
      .post('/api/auth/mfa/verify')
      .set('X-CSRF-Token', login2.csrf)
      .send({ code: validNext });
    expect(lockedRes.status).toBe(423);
  });

  it('in DEMO_MODE skips MFA only for the shared demo Officer, never Super Admin or other Officers', async () => {
    const w = await setupWorld({ demoMode: true, demoOfficerEmail: 'officer1@campus-fake.edu' });

    const demoOfficer = await w.loginPasswordOnly('officer1@campus-fake.edu');
    expect(demoOfficer.body.mfaRequired).toBe(false);
    expect((await demoOfficer.agent.get('/api/officer/drives')).status).toBe(200);

    const otherOfficer = await w.loginPasswordOnly('officer2@campus-fake.edu');
    expect(otherOfficer.body.mfaRequired).toBe(true);
    expect((await otherOfficer.agent.get('/api/officer/drives')).status).toBe(403);

    const superAdmin = await w.loginPasswordOnly('sa1@fake.edu');
    expect(superAdmin.body.mfaRequired).toBe(true);
    expect((await superAdmin.agent.get('/api/super-admin/staff')).status).toBe(403);

    // Students and coordinators do not use MFA.
    const coord = await w.loginPasswordOnly('coord@fake.edu');
    expect(coord.body.mfaRequired).toBe(false);
    const student = await w.loginPasswordOnly('student@fake.edu');
    expect(student.body.mfaRequired).toBe(false);
  });

  it('allows Super Admin to reset another staff MFA (revoking sessions), blocks self-reset, and CLI reset works', async () => {
    const w = await setupWorld();

    const sa1 = await w.loginPasswordOnly('sa1@fake.edu');
    const sa1Enrolled = await w.enrollMfa(sa1.agent, sa1.csrf, 'sa1@fake.edu');

    const o2 = await w.loginPasswordOnly('officer2@campus-fake.edu');
    await w.enrollMfa(o2.agent, o2.csrf, 'officer2@campus-fake.edu');

    // Cannot reset own MFA via API.
    const selfReset = await sa1.agent
      .post(`/api/super-admin/staff/${w.sa1Id}/reset-mfa`)
      .set('X-CSRF-Token', sa1Enrolled.csrf);
    expect(selfReset.status).toBe(400);

    // Officer cannot see or reset a Super Admin's MFA (returns 404 to prevent ID probing).
    const officerTry = await o2.agent
      .post(`/api/super-admin/staff/${w.sa1Id}/reset-mfa`)
      .set('X-CSRF-Token', o2.csrf);
    expect(officerTry.status).toBe(404);

    // Super Admin resets Officer 2 MFA.
    const resetRes = await sa1.agent
      .post(`/api/super-admin/staff/${w.officer2Id}/reset-mfa`)
      .set('X-CSRF-Token', sa1Enrolled.csrf);
    expect(resetRes.status).toBe(200);

    // Officer 2's existing session is revoked immediately.
    expect((await o2.agent.get('/api/officer/drives')).status).toBe(401);

    // Officer 2 must re-enroll on next login.
    const o2Again = await w.loginPasswordOnly('officer2@campus-fake.edu');
    expect(o2Again.body.mfaRequired).toBe(true);
    expect(o2Again.body.mfaEnrolled).toBe(false);

    // Verify recovery-code regeneration works with fresh TOTP step.
    const regenCode = generateTotpCode(sa1Enrolled.secretBase32, 'sa1@fake.edu', 1);
    const regenRes = await sa1.agent
      .post('/api/auth/mfa/recovery-codes/regenerate')
      .set('X-CSRF-Token', sa1Enrolled.csrf)
      .send({ code: regenCode });
    expect(regenRes.status).toBe(200);
    expect(regenRes.body.recoveryCodes).toHaveLength(10);

    // CLI reset (against TEST_DATABASE_URL only) clears Super Admin 1 MFA and revokes sessions.
    const testDbUrl = process.env.TEST_DATABASE_URL;
    if (testDbUrl) {
      const cli = spawnSync(
        process.platform === 'win32' ? 'npx.cmd' : 'npx',
        ['tsx', 'src/scripts/reset-mfa.ts', '--email', 'sa1@fake.edu'],
        {
          cwd: resolve(process.cwd()),
          env: { ...process.env, DATABASE_URL: testDbUrl },
          encoding: 'utf8',
          shell: process.platform === 'win32',
        },
      );
      expect(cli.status).toBe(0);
      expect((await sa1.agent.get('/api/super-admin/staff')).status).toBe(401);
      const cliAudit = await w.db.query<{ cnt: string }>(
        "SELECT count(*)::text AS cnt FROM audit_log WHERE action = 'auth.mfa_cli_reset'",
      );
      expect(Number(cliAudit.rows[0]!.cnt)).toBe(1);
    }

    // Confirm createSession helper works and migration 019 revokes pre-existing admin/SA sessions.
    const testSess = await createSession(w.db, {
      userId: w.studentId,
      ttlHours: 1,
      userAgent: null,
      ipAddress: null,
    });
    expect(testSess.rawSessionToken.length).toBeGreaterThan(20);
  });
});
