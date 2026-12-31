import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { hashPassword } from '../src/auth/crypto.js';
import type { DbPool } from '../src/db/types.js';
import { createMailer } from '../src/mail/mailer.js';
import { LocalDiskStorage } from '../src/storage/index.js';
import { TEST_MFA_KEY, completeMfaIfRequired } from './helpers/mfa.js';
import { createMigratedTestDb } from './helpers/testDb.js';

const openDbs: DbPool[] = [];
const tempDirs: string[] = [];

async function setupWorld() {
  const db = await createMigratedTestDb();
  openDbs.push(db);
  const uploadDir = await mkdtemp(join(tmpdir(), 'placement-restore-'));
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
    UPLOAD_DIR: uploadDir,
    MAX_RESUME_BYTES: 1024 * 1024,
    MAX_FORM_PROOF_BYTES: 1024 * 1024,
    MAX_ATTACHMENT_BYTES: 1024 * 1024,
    MAX_DRIVE_IMAGE_BYTES: 4 * 1024 * 1024,
    MAX_PREP_FILE_BYTES: 1024 * 1024,
    MAX_CSV_BYTES: 1024 * 1024,
    MAX_CSV_ROWS: 100,
    UPLOADS_ENABLED: true,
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

  const csId = (
    await db.query<{ id: number }>(
      "INSERT INTO departments (code, name, stream) VALUES ('U-CS', 'B.Sc. Computer Science (Unaided)', 'unaided') RETURNING id",
    )
  ).rows[0]!.id;
  const engId = (
    await db.query<{ id: number }>(
      "INSERT INTO departments (code, name, stream) VALUES ('A-ENG', 'BA English Literature', 'aided') RETURNING id",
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

  const saId = await mkUser('Super Admin', 'sa@fake.edu', 'super_admin', null);
  const officerId = await mkUser('Officer', 'officer@fake.edu', 'admin', null);
  const coordId = await mkUser('CS Coord', 'coord.cs@fake.edu', 'coordinator', csId);
  const stuId = await mkUser('Alice', 'alice@fake.edu', 'student', csId);
  await db.query(
    "INSERT INTO student_profiles (user_id, register_no, batch_year, arrears) VALUES ($1, '2026CS001', 2026, 0)",
    [stuId],
  );

  const login = async (email: string) => {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/login').send({ email, password, turnstileToken: 'ok' });
    expect(res.status).toBe(200);
    const mfa = await completeMfaIfRequired(agent, res.body);
    return { agent, csrf: mfa.csrfToken };
  };

  return { db, app, password, csId, engId, saId, officerId, coordId, stuId, login };
}

afterEach(async () => {
  while (openDbs.length > 0) {
    await openDbs.pop()!.close();
  }
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Restore deleted records (all 8 entity types)', () => {
  it('enforces permissions: Officer restores 5 placement types, refused on admin types; Coordinator/Student refused everywhere', async () => {
    const w = await setupWorld();
    const sa = await w.login('sa@fake.edu');
    const off = await w.login('officer@fake.edu');
    const coord = await w.login('coord.cs@fake.edu');
    const stu = await w.login('alice@fake.edu');

    // Coordinator and student refused on both deleted lists and restore endpoints.
    for (const s of [coord, stu]) {
      expect((await s.agent.get('/api/officer/deleted')).status).toBe(403);
      expect((await s.agent.get('/api/super-admin/deleted')).status).toBe(403);
      expect((await s.agent.post('/api/officer/companies/1/restore').set('X-CSRF-Token', s.csrf)).status).toBe(403);
      expect((await s.agent.post('/api/super-admin/students/1/restore').set('X-CSRF-Token', s.csrf)).status).toBe(403);
    }

    // Officer refused on Super Admin-only restores.
    expect((await off.agent.get('/api/super-admin/deleted')).status).toBe(403);
    expect((await off.agent.post(`/api/super-admin/departments/${w.engId}/restore`).set('X-CSRF-Token', off.csrf)).status).toBe(403);
    expect((await off.agent.post(`/api/super-admin/staff/${w.coordId}/restore`).set('X-CSRF-Token', off.csrf)).status).toBe(403);
    expect((await off.agent.post(`/api/super-admin/students/${w.stuId}/restore`).set('X-CSRF-Token', off.csrf)).status).toBe(403);

    // Officer CAN access /api/officer/deleted and Super Admin CAN too.
    expect((await off.agent.get('/api/officer/deleted')).status).toBe(200);
    expect((await sa.agent.get('/api/officer/deleted')).status).toBe(200);
    expect((await sa.agent.get('/api/super-admin/deleted')).status).toBe(200);
  });

  it('restores companies, drives, rounds, results, and prep without re-sending old alerts, and handles conflicts', async () => {
    const w = await setupWorld();
    const off = await w.login('officer@fake.edu');
    const stu = await w.login('alice@fake.edu');

    // Create company, drive, rounds, publish, register student, add results, add prep.
    const compRes = await off.agent
      .post('/api/officer/companies')
      .set('X-CSRF-Token', off.csrf)
      .send({ name: 'RestoreCorp' });
    const compId = compRes.body.company.id as string;

    const driveRes = await off.agent
      .post('/api/officer/drives')
      .set('X-CSRF-Token', off.csrf)
      .send({
        companyId: compId,
        title: 'Analyst',
        description: 'Drive description for restore test.',
        driveDate: '2027-02-15',
        deadline: '2027-02-10T17:00:00+05:30',
        noLinkProvided: true,
        departmentIds: [w.csId],
        batchYears: [2026],
        rounds: [
          { roundNo: 1, name: 'Aptitude', isFinal: false },
          { roundNo: 2, name: 'HR Final', isFinal: true },
        ],
      });
    const driveId = driveRes.body.drive.id as string;

    await off.agent
      .post(`/api/officer/drives/${driveId}/status`)
      .set('X-CSRF-Token', off.csrf)
      .send({ status: 'published' });

    const driveDetail = await off.agent.get(`/api/officer/drives/${driveId}`);
    const rounds = driveDetail.body.drive.rounds as Array<{ id: string; roundNo: number }>;
    const r1 = rounds.find((r) => r.roundNo === 1)!;
    const r2 = rounds.find((r) => r.roundNo === 2)!;

    const regRes = await stu.agent
      .post(`/api/student/drives/${driveId}/register`)
      .set('X-CSRF-Token', stu.csrf)
      .send({ shareConsent: false });
    const appId = regRes.body.application.id as string;

    await off.agent
      .put(`/api/officer/drives/${driveId}/rounds/${r1.id}/results/${appId}`)
      .set('X-CSRF-Token', off.csrf)
      .send({ outcome: 'cleared' });
    await off.agent
      .put(`/api/officer/drives/${driveId}/rounds/${r2.id}/results/${appId}`)
      .set('X-CSRF-Token', off.csrf)
      .send({ outcome: 'cleared' });

    const prepRes = await off.agent
      .post('/api/prep')
      .set('X-CSRF-Token', off.csrf)
      .send({
        title: 'Restore Prep Link',
        category: 'aptitude',
        contentUrl: 'https://example.edu/prep',
        departmentIds: [w.csId],
      });
    expect(prepRes.status).toBe(201);
    const prepId = prepRes.body.material.id as string;

    // Soft-delete prep, result R2, round R2, drive, company.
    expect((await off.agent.delete(`/api/prep/${prepId}`).set('X-CSRF-Token', off.csrf)).status).toBe(200);
    expect((await off.agent.delete(`/api/officer/drives/${driveId}/rounds/${r2.id}/results/${appId}`).set('X-CSRF-Token', off.csrf)).status).toBe(200);
    expect((await off.agent.delete(`/api/officer/drives/${driveId}/rounds/${r2.id}`).set('X-CSRF-Token', off.csrf)).status).toBe(200);
    expect((await off.agent.delete(`/api/officer/drives/${driveId}`).set('X-CSRF-Token', off.csrf)).status).toBe(200);
    expect((await off.agent.delete(`/api/officer/companies/${compId}`).set('X-CSRF-Token', off.csrf)).status).toBe(200);

    // Record exact notification count right BEFORE any restore.
    const beforeNotifs = Number(
      (await w.db.query<{ cnt: string }>('SELECT count(*)::text AS cnt FROM notifications')).rows[0]!.cnt,
    );

    // Conflict: restoring drive while its company is deleted fails (409).
    expect((await off.agent.post(`/api/officer/drives/${driveId}/restore`).set('X-CSRF-Token', off.csrf)).status).toBe(409);

    // Conflict: duplicate active company name blocks restore (409).
    const dupComp = await off.agent
      .post('/api/officer/companies')
      .set('X-CSRF-Token', off.csrf)
      .send({ name: 'restorecorp' });
    expect(dupComp.status).toBe(201);
    expect((await off.agent.post(`/api/officer/companies/${compId}/restore`).set('X-CSRF-Token', off.csrf)).status).toBe(409);
    await off.agent.delete(`/api/officer/companies/${dupComp.body.company.id}`).set('X-CSRF-Token', off.csrf);

    // Now restore company -> drive -> round R2 -> result R2 -> prep.
    expect((await off.agent.post(`/api/officer/companies/${compId}/restore`).set('X-CSRF-Token', off.csrf)).status).toBe(200);
    expect((await off.agent.post(`/api/officer/drives/${driveId}/restore`).set('X-CSRF-Token', off.csrf)).status).toBe(200);

    // Conflict: restoring result R2 while round R2 is still deleted fails (409).
    expect(
      (await off.agent.post(`/api/officer/drives/${driveId}/rounds/${r2.id}/results/${appId}/restore`).set('X-CSRF-Token', off.csrf)).status,
    ).toBe(409);

    expect((await off.agent.post(`/api/officer/drives/${driveId}/rounds/${r2.id}/restore`).set('X-CSRF-Token', off.csrf)).status).toBe(200);
    const restoreResultRes = await off.agent
      .post(`/api/officer/drives/${driveId}/rounds/${r2.id}/results/${appId}/restore`)
      .set('X-CSRF-Token', off.csrf);
    expect(restoreResultRes.status).toBe(200);
    expect(restoreResultRes.body.result.status).toBe('selected');

    expect((await off.agent.post(`/api/officer/prep/${prepId}/restore`).set('X-CSRF-Token', off.csrf)).status).toBe(200);

    // ZERO new notifications sent during all restores!
    const afterNotifs = Number(
      (await w.db.query<{ cnt: string }>('SELECT count(*)::text AS cnt FROM notifications')).rows[0]!.cnt,
    );
    expect(afterNotifs).toBe(beforeNotifs);

    // Audit log captured every restore under the Officer.
    const auditActions = await w.db.query<{ action: string; actor_id: string }>(
      "SELECT action, actor_id::text AS actor_id FROM audit_log WHERE action LIKE '%restored' ORDER BY id ASC",
    );
    expect(auditActions.rows.map((r) => r.action)).toEqual([
      'company.restored',
      'drive.restored',
      'drive.round_restored',
      'results.restored',
      'prep.restored',
    ]);
    expect(auditActions.rows.every((r) => r.actor_id === w.officerId)).toBe(true);
  });

  it('restores departments, staff, and students as deactivated and blocks email/regno/course/coordinator conflicts', async () => {
    const w = await setupWorld();
    const sa = await w.login('sa@fake.edu');

    // Create a fresh department with no active users, then delete it.
    const newDeptRes = await sa.agent
      .post('/api/super-admin/departments')
      .set('X-CSRF-Token', sa.csrf)
      .send({ departmentName: 'Commerce', name: 'B.Com Test', stream: 'unaided' });
    const deptId = newDeptRes.body.department.id as number;
    expect((await sa.agent.delete(`/api/super-admin/departments/${deptId}`).set('X-CSRF-Token', sa.csrf)).status).toBe(200);

    // Conflict: active course with same name+stream blocks restore.
    const dupDept = await sa.agent
      .post('/api/super-admin/departments')
      .set('X-CSRF-Token', sa.csrf)
      .send({ departmentName: 'Other Dept', name: 'b.com test', stream: 'unaided' });
    expect(dupDept.status).toBe(201);
    expect((await sa.agent.post(`/api/super-admin/departments/${deptId}/restore`).set('X-CSRF-Token', sa.csrf)).status).toBe(409);
    await sa.agent.delete(`/api/super-admin/departments/${dupDept.body.department.id}`).set('X-CSRF-Token', sa.csrf);
    expect((await sa.agent.post(`/api/super-admin/departments/${deptId}/restore`).set('X-CSRF-Token', sa.csrf)).status).toBe(200);

    // Staff: deactivate and delete coordinator, verify email reuse conflict, then restore as DEACTIVATED.
    await sa.agent
      .patch(`/api/super-admin/staff/${w.coordId}`)
      .set('X-CSRF-Token', sa.csrf)
      .send({ isActive: false });
    expect((await sa.agent.delete(`/api/super-admin/staff/${w.coordId}`).set('X-CSRF-Token', sa.csrf)).status).toBe(200);

    const newCoord = await sa.agent
      .post('/api/super-admin/staff')
      .set('X-CSRF-Token', sa.csrf)
      .send({ name: 'Replacement', email: 'coord.cs@fake.edu', role: 'coordinator', departmentId: w.csId });
    expect(newCoord.status).toBe(201);
    expect((await sa.agent.post(`/api/super-admin/staff/${w.coordId}/restore`).set('X-CSRF-Token', sa.csrf)).status).toBe(409);

    await sa.agent.patch(`/api/super-admin/staff/${newCoord.body.staff.id}`).set('X-CSRF-Token', sa.csrf).send({ isActive: false });
    await sa.agent.delete(`/api/super-admin/staff/${newCoord.body.staff.id}`).set('X-CSRF-Token', sa.csrf);

    const restoredStaff = await sa.agent
      .post(`/api/super-admin/staff/${w.coordId}/restore`)
      .set('X-CSRF-Token', sa.csrf);
    expect(restoredStaff.status).toBe(200);
    expect(restoredStaff.body.staff.email).toBe('coord.cs@fake.edu');
    const staffRow = (
      await w.db.query<{ is_active: boolean; email: string }>(
        'SELECT is_active, email FROM users WHERE id = $1',
        [w.coordId],
      )
    ).rows[0]!;
    expect(staffRow.is_active).toBe(false);
    expect(staffRow.email).toBe('coord.cs@fake.edu');

    // Cannot log in while deactivated after restore.
    const blockedStaffLogin = await request(w.app)
      .post('/api/auth/login')
      .send({ email: 'coord.cs@fake.edu', password: w.password, turnstileToken: 'ok' });
    expect(blockedStaffLogin.status).toBe(401);

    // Student: delete Alice, reuse register_no, verify conflict, free register_no, restore as DEACTIVATED.
    expect((await sa.agent.delete(`/api/super-admin/students/${w.stuId}`).set('X-CSRF-Token', sa.csrf)).status).toBe(200);
    const dupStu = await sa.agent
      .post('/api/super-admin/students')
      .set('X-CSRF-Token', sa.csrf)
      .send({
        name: 'Alice Clone',
        email: 'clone@fake.edu',
        registerNo: '2026CS001',
        departmentId: w.csId,
        batchYear: 2026,
        arrears: 0,
      });
    expect(dupStu.status).toBe(201);
    expect((await sa.agent.post(`/api/super-admin/students/${w.stuId}/restore`).set('X-CSRF-Token', sa.csrf)).status).toBe(409);
    await sa.agent.delete(`/api/super-admin/students/${dupStu.body.student.id}`).set('X-CSRF-Token', sa.csrf);

    const restoredStu = await sa.agent
      .post(`/api/super-admin/students/${w.stuId}/restore`)
      .set('X-CSRF-Token', sa.csrf);
    expect(restoredStu.status).toBe(200);
    expect(restoredStu.body.student.email).toBe('alice@fake.edu');
    expect(restoredStu.body.student.registerNo).toBe('2026CS001');
    const stuRow = (
      await w.db.query<{ is_active: boolean; email: string; register_no: string }>(
        `SELECT u.is_active, u.email, sp.register_no
         FROM users u JOIN student_profiles sp ON sp.user_id = u.id
         WHERE u.id = $1`,
        [w.stuId],
      )
    ).rows[0]!;
    expect(stuRow.is_active).toBe(false);
    expect(stuRow.email).toBe('alice@fake.edu');
    expect(stuRow.register_no).toBe('2026CS001');

    // Cannot log in while deactivated after restore.
    const blockedStuLogin = await request(w.app)
      .post('/api/auth/login')
      .send({ email: 'alice@fake.edu', password: w.password, turnstileToken: 'ok' });
    expect(blockedStuLogin.status).toBe(401);
  });
});
