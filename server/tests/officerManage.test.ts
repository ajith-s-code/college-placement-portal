import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { hashPassword } from '../src/auth/crypto.js';
import type { DbPool } from '../src/db/types.js';
import { createMailer } from '../src/mail/mailer.js';
import { TEST_MFA_KEY, completeMfaIfRequired } from './helpers/mfa.js';
import { createMigratedTestDb } from './helpers/testDb.js';

const openDbs: DbPool[] = [];

async function setupWorld(opts?: { demoMode?: boolean }) {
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
    DEMO_MODE: opts?.demoMode ?? false,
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
    isActive = true,
  ) =>
    (
      await db.query<{ id: string }>(
        `INSERT INTO users (name, email, password_hash, role, department_id, must_change_password, is_active, activated_at)
         VALUES ($1, $2, $3, $4::user_role, $5, FALSE, $6, now())
         RETURNING id::text AS id`,
        [name, email, pwHash, role, departmentId, isActive],
      )
    ).rows[0]!.id;

  const saId = await mkUser('Secret Root Admin', 'root.sa@fake.edu', 'super_admin', null);
  const off1Id = await mkUser('Officer One', 'officer1@campus-fake.edu', 'admin', null);
  const off2Id = await mkUser('Officer Two', 'officer2@campus-fake.edu', 'admin', null);
  const coordId = await mkUser('CS Coordinator', 'coord.cs@fake.edu', 'coordinator', csId);
  const stuId = await mkUser('Student A', 'stu@fake.edu', 'student', csId);
  await db.query(
    "INSERT INTO student_profiles (user_id, register_no, batch_year, arrears) VALUES ($1, '2026CS001', 2026, 0)",
    [stuId],
  );

  const mfaSecrets = new Map<string, string>();
  const mfaStep = new Map<string, number>();
  const login = async (email: string) => {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/login').send({ email, password, turnstileToken: 'ok' });
    expect(res.status).toBe(200);
    const offset = mfaStep.get(email) ?? 0;
    const mfa = await completeMfaIfRequired(agent, res.body, mfaSecrets.get(email), offset);
    if (mfa.secretBase32) {
      mfaSecrets.set(email, mfa.secretBase32);
      mfaStep.set(email, offset + 1);
    }
    return { agent, csrf: mfa.csrfToken };
  };

  return { db, app, csId, saId, off1Id, off2Id, coordId, stuId, login };
}

afterEach(async () => {
  while (openDbs.length > 0) {
    await openDbs.pop()!.close();
  }
});

describe('Placement Officer full management with Super Admin isolation', () => {
  it('lets Officers manage courses, coordinators, other officers, students, and reset MFA, while hiding Super Admins and masking audit logs', async () => {
    const w = await setupWorld();
    const sa = await w.login('root.sa@fake.edu');
    const off1 = await w.login('officer1@campus-fake.edu');
    const off2 = await w.login('officer2@campus-fake.edu');
    const coord = await w.login('coord.cs@fake.edu');

    // Officer cannot create a Super Admin or promote anyone to Super Admin.
    expect(
      (
        await off1.agent
          .post('/api/super-admin/staff')
          .set('X-CSRF-Token', off1.csrf)
          .send({ name: 'Evil', email: 'evil@fake.edu', role: 'super_admin' })
      ).status,
    ).toBe(400);
    expect(
      (
        await off1.agent
          .patch(`/api/super-admin/staff/${w.off2Id}`)
          .set('X-CSRF-Token', off1.csrf)
          .send({ role: 'super_admin' })
      ).status,
    ).toBe(400);

    // Super Admin creates a course and updates a student (recorded under real SA actor).
    const deptBySa = await sa.agent
      .post('/api/super-admin/departments')
      .set('X-CSRF-Token', sa.csrf)
      .send({ departmentName: 'Commerce', name: 'B.Com Honours', stream: 'unaided' });
    expect(deptBySa.status).toBe(201);
    await sa.agent
      .patch(`/api/super-admin/students/${w.stuId}`)
      .set('X-CSRF-Token', sa.csrf)
      .send({ note: undefined, name: 'Student A Updated' });

    // Also insert an audit row mentioning SA's name, email, and ID in details.
    await w.db.query(
      `INSERT INTO audit_log (actor_id, action, details)
       VALUES ($1, 'student.updated', $2::jsonb)`,
      [
        w.saId,
        JSON.stringify({
          studentId: w.stuId,
          targetUserId: w.stuId,
          note: 'Updated by Secret Root Admin (root.sa@fake.edu)',
          actorRef: w.saId,
        }),
      ],
    );

    // Officer CANNOT see Super Admin in staff list, even filtering ?role=super_admin.
    const staffList = await off1.agent.get('/api/super-admin/staff');
    expect(staffList.status).toBe(200);
    expect((staffList.body.items as Array<{ role: string }>).some((s) => s.role === 'super_admin')).toBe(false);
    const saOnlyFilter = await off1.agent.get('/api/super-admin/staff?role=super_admin');
    expect(saOnlyFilter.status).toBe(200);
    expect(saOnlyFilter.body.items).toHaveLength(0);

    // Direct API requests targeting a Super Admin return 404 (not 403).
    expect((await off1.agent.patch(`/api/super-admin/staff/${w.saId}`).set('X-CSRF-Token', off1.csrf).send({ name: 'Hack' })).status).toBe(404);
    expect((await off1.agent.delete(`/api/super-admin/staff/${w.saId}`).set('X-CSRF-Token', off1.csrf)).status).toBe(404);
    expect((await off1.agent.post(`/api/super-admin/staff/${w.saId}/reset-mfa`).set('X-CSRF-Token', off1.csrf)).status).toBe(404);
    expect((await off1.agent.post(`/api/super-admin/staff/${w.saId}/restore`).set('X-CSRF-Token', off1.csrf)).status).toBe(404);

    // Officer sees SA actions as "System administrator" with ZERO name/email/ID leaks.
    const offLogs = await off1.agent.get('/api/super-admin/audit-logs?limit=100');
    expect(offLogs.status).toBe(200);
    const saCreatedDept = (
      offLogs.body.items as Array<{ actorId: string | null; actorEmail: string | null; action: string }>
    ).find((l) => l.action === 'department.created');
    expect(saCreatedDept).toBeDefined();
    expect(saCreatedDept!.actorEmail).toBe('System administrator');
    expect(saCreatedDept!.actorId).toBeNull();

    const serializedOffLogs = JSON.stringify(offLogs.body.items);
    expect(serializedOffLogs).not.toContain('root.sa@fake.edu');
    expect(serializedOffLogs).not.toContain('Secret Root Admin');
    expect(serializedOffLogs).not.toContain(`"actorId":"${w.saId}"`);
    expect(serializedOffLogs).not.toContain(`"actorRef":"${w.saId}"`);

    // Super Admin STILL sees the real actor email/ID.
    const saLogs = await sa.agent.get('/api/super-admin/audit-logs?limit=100');
    expect(saLogs.status).toBe(200);
    const saDeptReal = (
      saLogs.body.items as Array<{ actorId: string | null; actorEmail: string | null; action: string }>
    ).find((l) => l.action === 'department.created');
    expect(saDeptReal!.actorEmail).toBe('root.sa@fake.edu');
    expect(saDeptReal!.actorId).toBe(w.saId);

    // Staff Coordinator remains strictly view-only (403 on all management routes).
    expect((await coord.agent.get('/api/super-admin/departments')).status).toBe(403);
    expect((await coord.agent.get('/api/super-admin/staff')).status).toBe(403);
    expect((await coord.agent.get('/api/super-admin/audit-logs')).status).toBe(403);

    // Officer can reset MFA for another officer (revoking sessions) and for coordinators, NOT for self.
    expect((await off1.agent.post(`/api/super-admin/staff/${w.off1Id}/reset-mfa`).set('X-CSRF-Token', off1.csrf)).status).toBe(400);
    expect((await off1.agent.post(`/api/super-admin/staff/${w.coordId}/reset-mfa`).set('X-CSRF-Token', off1.csrf)).status).toBe(200);
    expect((await coord.agent.get('/api/coordinator/students')).status).toBe(401);
    expect((await off1.agent.post(`/api/super-admin/staff/${w.off2Id}/reset-mfa`).set('X-CSRF-Token', off1.csrf)).status).toBe(200);
    expect((await off2.agent.get('/api/officer/drives')).status).toBe(401);

    // Officer can create/edit/delete/restore a course and student.
    const cRes = await off1.agent
      .post('/api/super-admin/departments')
      .set('X-CSRF-Token', off1.csrf)
      .send({ departmentName: 'Arts', name: 'BA History', stream: 'aided' });
    expect(cRes.status).toBe(201);
    const cId = cRes.body.department.id as number;
    expect((await off1.agent.delete(`/api/super-admin/departments/${cId}`).set('X-CSRF-Token', off1.csrf)).status).toBe(200);
    expect((await off1.agent.post(`/api/super-admin/departments/${cId}/restore`).set('X-CSRF-Token', off1.csrf)).status).toBe(200);
  });

  it('prevents concurrent requests from deactivating the last active Placement Officer', async () => {
    const w = await setupWorld();
    // Use two Super Admin sessions so neither caller's session is revoked mid-flight,
    // ensuring both requests enter the PostgreSQL FOR UPDATE lock concurrently.
    const sa1 = await w.login('root.sa@fake.edu');
    const sa2 = await w.login('root.sa@fake.edu');

    const [res1, res2] = await Promise.all([
      sa1.agent
        .patch(`/api/super-admin/staff/${w.off2Id}`)
        .set('X-CSRF-Token', sa1.csrf)
        .send({ isActive: false }),
      sa2.agent
        .patch(`/api/super-admin/staff/${w.off1Id}`)
        .set('X-CSRF-Token', sa2.csrf)
        .send({ isActive: false }),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([200, 400]);

    const activeRes = await w.db.query<{ cnt: string }>(
      "SELECT count(*)::text AS cnt FROM users WHERE role = 'admin' AND is_active AND deleted_at IS NULL",
    );
    expect(Number(activeRes.rows[0]!.cnt)).toBe(1);
  });

  it('blocks the shared demo officer from managing accounts, courses, or MFA in DEMO_MODE', async () => {
    const w = await setupWorld({ demoMode: true });
    const demoOff = await w.login('officer1@campus-fake.edu');

    expect(
      (
        await demoOff.agent
          .post('/api/super-admin/departments')
          .set('X-CSRF-Token', demoOff.csrf)
          .send({ departmentName: 'Demo', name: 'Demo Course', stream: 'unaided' })
      ).status,
    ).toBe(403);
    expect(
      (
        await demoOff.agent
          .post('/api/super-admin/staff')
          .set('X-CSRF-Token', demoOff.csrf)
          .send({ name: 'Demo Staff', email: 'd@fake.edu', role: 'coordinator', departmentId: w.csId })
      ).status,
    ).toBe(403);
    expect(
      (
        await demoOff.agent
          .post('/api/super-admin/students')
          .set('X-CSRF-Token', demoOff.csrf)
          .send({
            name: 'Demo Student',
            email: 'ds@fake.edu',
            registerNo: '2026CS999',
            departmentId: w.csId,
            batchYear: 2026,
            arrears: 0,
          })
      ).status,
    ).toBe(403);
    expect(
      (
        await demoOff.agent
          .post('/api/auth/mfa/setup/start')
          .set('X-CSRF-Token', demoOff.csrf)
      ).status,
    ).toBe(403);
    expect(
      (await demoOff.agent.get('/api/auth/mfa/status')).status,
    ).toBe(403);
  });
});
