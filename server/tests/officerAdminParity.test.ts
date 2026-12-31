import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { hashPassword } from '../src/auth/crypto.js';
import type { DbPool } from '../src/db/types.js';
import { createMailer } from '../src/mail/mailer.js';
import { createMigratedTestDb } from './helpers/testDb.js';
import { TEST_MFA_KEY, completeMfaIfRequired } from './helpers/mfa.js';

const openDbs: DbPool[] = [];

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
    UPLOAD_DIR: './tmp-parity-uploads',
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
    deptId: number | null,
  ) =>
    (
      await db.query<{ id: string }>(
        `INSERT INTO users (name, email, password_hash, role, department_id, must_change_password, is_active, activated_at)
         VALUES ($1, $2, $3, $4::user_role, $5, FALSE, TRUE, now())
         RETURNING id::text AS id`,
        [name, email, pwHash, role, deptId],
      )
    ).rows[0]!.id;

  const saId = await mkUser('SA', 'sa@fake.edu', 'super_admin', null);
  const officerId = await mkUser('Officer', 'officer@fake.edu', 'admin', null);
  await mkUser('Coord', 'coord@fake.edu', 'coordinator', csId);
  const studentId = await mkUser('Student', 'stu@fake.edu', 'student', csId);
  await db.query(
    `INSERT INTO student_profiles (user_id, register_no, batch_year, cgpa, arrears)
     VALUES ($1, '2026UCS001', 2026, 8.0, 0)`,
    [studentId],
  );

  const login = async (email: string) => {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/login').send({ email, password, turnstileToken: 'ok' });
    expect(res.status).toBe(200);
    const mfa = await completeMfaIfRequired(agent, res.body);
    return { agent, csrf: mfa.csrfToken };
  };

  return { db, csId, saId, officerId, studentId, login };
}

afterEach(async () => {
  while (openDbs.length > 0) {
    await openDbs.pop()!.close();
  }
});

describe('Placement Officer and Super Admin parity with safeguards', () => {
  it.each([
    { label: 'Placement Officer (admin)', email: 'officer@fake.edu' },
    { label: 'Super Admin (super_admin)', email: 'sa@fake.edu' },
  ])('$label can create, edit, and safely delete companies, drives, rounds, results, and prep', async ({ email }) => {
    const { db, csId, studentId, login } = await setupWorld();
    const actor = await login(email);
    const stu = await login('stu@fake.edu');
    const coord = await login('coord@fake.edu');

    // Create & edit company
    const compRes = await actor.agent
      .post('/api/officer/companies')
      .set('x-csrf-token', actor.csrf)
      .send({ name: 'Parity Corp', website: 'https://parity.example' });
    expect(compRes.status).toBe(201);
    const companyId = compRes.body.company.id as string;

    expect(
      (
        await actor.agent
          .patch(`/api/officer/companies/${companyId}`)
          .set('x-csrf-token', actor.csrf)
          .send({ name: 'Parity Corp Ltd' })
      ).status,
    ).toBe(200);

    // Create, edit, publish drive with round
    const driveRes = await actor.agent
      .post('/api/officer/drives')
      .set('x-csrf-token', actor.csrf)
      .send({
        companyId,
        title: 'Parity Engineer',
        description: 'Parity role.',
        noLinkProvided: true,
        driveDate: '2027-03-01',
        deadline: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
        departmentIds: [csId],
        batchYears: [2026],
        rounds: [{ roundNo: 1, name: 'Screening', isFinal: true }],
      });
    expect(driveRes.status).toBe(201);
    const driveId = driveRes.body.drive.id as string;

    expect(
      (
        await actor.agent
          .post(`/api/officer/drives/${driveId}/status`)
          .set('x-csrf-token', actor.csrf)
          .send({ status: 'published' })
      ).status,
    ).toBe(200);

    // Safeguard: company with active drive cannot be deleted
    const blockedCompDel = await actor.agent
      .delete(`/api/officer/companies/${companyId}`)
      .set('x-csrf-token', actor.csrf);
    expect(blockedCompDel.status).toBe(409);

    // Student registers, actor records result, then deletes round -> recalculates & notifies
    const regRes = await stu.agent
      .post(`/api/student/drives/${driveId}/register`)
      .set('x-csrf-token', stu.csrf);
    expect(regRes.status).toBe(201);
    const appId = regRes.body.application.id as string;

    const dDetail = await actor.agent.get(`/api/officer/drives/${driveId}`);
    const roundId = dDetail.body.drive.rounds[0].id as string;

    expect(
      (
        await actor.agent
          .put(`/api/officer/drives/${driveId}/rounds/${roundId}/results/${appId}`)
          .set('x-csrf-token', actor.csrf)
          .send({ outcome: 'cleared' })
      ).status,
    ).toBe(200);

    // Coordinator and student refused on all delete endpoints
    expect((await coord.agent.delete(`/api/officer/companies/${companyId}`).set('x-csrf-token', coord.csrf)).status).toBe(403);
    expect((await coord.agent.delete(`/api/officer/drives/${driveId}`).set('x-csrf-token', coord.csrf)).status).toBe(403);
    expect((await coord.agent.delete(`/api/officer/drives/${driveId}/rounds/${roundId}`).set('x-csrf-token', coord.csrf)).status).toBe(403);
    expect((await stu.agent.delete(`/api/officer/drives/${driveId}`).set('x-csrf-token', stu.csrf)).status).toBe(403);

    // Delete round -> recalculates student back from selected to registered
    expect(
      (
        await actor.agent
          .delete(`/api/officer/drives/${driveId}/rounds/${roundId}`)
          .set('x-csrf-token', actor.csrf)
      ).status,
    ).toBe(200);
    const appStatus = await db.query<{ status: string }>('SELECT status::text AS status FROM applications WHERE id = $1', [appId]);
    expect(appStatus.rows[0]!.status).toBe('registered');

    // Delete published drive -> notifies registered student, preserves application row
    const delDrive = await actor.agent
      .delete(`/api/officer/drives/${driveId}`)
      .set('x-csrf-token', actor.csrf);
    expect(delDrive.status).toBe(200);
    expect(delDrive.body.notifiedStudents).toBe(1);
    const deletedNotif = await db.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM notifications WHERE user_id = $1 AND event_key = $2",
      [studentId, `drive_deleted:${driveId}`],
    );
    expect(Number(deletedNotif.rows[0]!.count)).toBe(1);

    // Now company has no active drives -> delete succeeds
    expect(
      (
        await actor.agent
          .delete(`/api/officer/companies/${companyId}`)
          .set('x-csrf-token', actor.csrf)
      ).status,
    ).toBe(200);

    // Create, edit, and delete prep material
    const prepRes = await actor.agent
      .post('/api/prep')
      .set('x-csrf-token', actor.csrf)
      .send({
        title: 'Parity Prep',
        category: 'aptitude',
        contentUrl: 'https://example.edu/parity',
        isAllCourses: true,
        departmentIds: [],
      });
    expect(prepRes.status).toBe(201);
    const prepId = prepRes.body.material.id as string;
    expect(
      (
        await actor.agent
          .patch(`/api/prep/${prepId}`)
          .set('x-csrf-token', actor.csrf)
          .send({ title: 'Parity Prep Updated' })
      ).status,
    ).toBe(200);
    expect(
      (await actor.agent.delete(`/api/prep/${prepId}`).set('x-csrf-token', actor.csrf)).status,
    ).toBe(200);

    // Activity log recorded every delete action
    const auditActions = await db.query<{ action: string }>(
      "SELECT action FROM audit_log WHERE action IN ('company.deleted', 'drive.deleted', 'drive.round_deleted', 'prep.deleted')",
    );
    const actionSet = new Set(auditActions.rows.map((r) => r.action));
    expect(actionSet.has('company.deleted')).toBe(true);
    expect(actionSet.has('drive.deleted')).toBe(true);
    expect(actionSet.has('drive.round_deleted')).toBe(true);
    expect(actionSet.has('prep.deleted')).toBe(true);
  });

  it('allows Placement Officer to manage courses, staff (non-SA), students, and masked audit logs', async () => {
    const { login, saId } = await setupWorld();
    const officer = await login('officer@fake.edu');
    expect((await officer.agent.get('/api/super-admin/departments')).status).toBe(200);
    const staffRes = await officer.agent.get('/api/super-admin/staff');
    expect(staffRes.status).toBe(200);
    expect((staffRes.body.items as Array<{ id: string }>).some((s) => s.id === saId)).toBe(false);
    expect((await officer.agent.get('/api/super-admin/students')).status).toBe(200);
    expect((await officer.agent.get('/api/super-admin/audit-logs')).status).toBe(200);
  });

  it('lets both Placement Officer and Super Admin preview and confirm student CSV import with actor audit log, while refusing coordinators and students', async () => {
    const db = await createMigratedTestDb();
    openDbs.push(db);
    const mailer = createMailer({ mode: 'memory', from: 'Test <noreply@example.edu>' });
    const baseEnv: CreateAppOptions['env'] = {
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
      UPLOAD_DIR: './tmp-csv-parity',
      MAX_RESUME_BYTES: 1024 * 1024,
      MAX_FORM_PROOF_BYTES: 1024 * 1024,
      MAX_ATTACHMENT_BYTES: 1024 * 1024,
      MAX_DRIVE_IMAGE_BYTES: 4 * 1024 * 1024,
      MAX_PREP_FILE_BYTES: 1024 * 1024,
      MAX_CSV_BYTES: 1024 * 1024,
      MAX_CSV_ROWS: 100,
      DEMO_MODE: false,
      UPLOADS_ENABLED: false,
      MFA_ENCRYPTION_KEY: TEST_MFA_KEY,
    };
    const app = createApp({
      db,
      env: baseEnv,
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
    const mk = async (email: string, role: 'super_admin' | 'admin' | 'coordinator' | 'student', deptId: number | null) =>
      (
        await db.query<{ id: string }>(
          `INSERT INTO users (name, email, password_hash, role, department_id, must_change_password, is_active, activated_at)
           VALUES ($1, $1, $2, $3::user_role, $4, FALSE, TRUE, now())
           RETURNING id::text AS id`,
          [email, pwHash, role, deptId],
        )
      ).rows[0]!.id;

    const saId = await mk('sa.csv@fake.edu', 'super_admin', null);
    const officerId = await mk('off.csv@fake.edu', 'admin', null);
    await mk('coord.csv@fake.edu', 'coordinator', csId);
    const stuId = await mk('stu.csv@fake.edu', 'student', csId);
    await db.query(
      "INSERT INTO student_profiles (user_id, register_no, batch_year, cgpa, arrears) VALUES ($1, '2026UCS010', 2026, NULL, 0)",
      [stuId],
    );

    const mfaSecrets = new Map<string, string>();
    const mfaStep = new Map<string, number>();
    const loginOn = async (targetApp: typeof app, email: string) => {
      const agent = request.agent(targetApp);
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

    const sa = await loginOn(app, 'sa.csv@fake.edu');
    const officer = await loginOn(app, 'off.csv@fake.edu');
    const coord = await loginOn(app, 'coord.csv@fake.edu');
    const stu = await loginOn(app, 'stu.csv@fake.edu');

    const header = 'name,email,register_no,course_name,stream,batch_year,cgpa,arrears\n';
    const officerCsv = Buffer.from(
      `${header}Off Import,off.imp@student-fake.edu,2026UCS201,B.Sc. Computer Science,unaided,2026,8.1,0\n`,
      'utf8',
    );
    const saCsv = Buffer.from(
      `${header}SA Import,sa.imp@student-fake.edu,2026UCS202,B.Sc. Computer Science,unaided,2026,,0\n`,
      'utf8',
    );

    // Coordinators & students refused on both preview and confirm
    for (const denied of [coord, stu]) {
      expect(
        (
          await denied.agent
            .post('/api/officer/students/import/preview')
            .set('x-csrf-token', denied.csrf)
            .attach('file', saCsv, { filename: 's.csv', contentType: 'text/csv' })
        ).status,
      ).toBe(403);
      expect(
        (
          await denied.agent
            .post('/api/officer/students/import/confirm')
            .set('x-csrf-token', denied.csrf)
            .attach('file', saCsv, { filename: 's.csv', contentType: 'text/csv' })
        ).status,
      ).toBe(403);
    }

    // Officer preview & confirm -> audit_log attributed to officerId
    expect(
      (
        await officer.agent
          .post('/api/officer/students/import/preview')
          .set('x-csrf-token', officer.csrf)
          .attach('file', officerCsv, { filename: 'o.csv', contentType: 'text/csv' })
      ).status,
    ).toBe(200);
    const offConfirm = await officer.agent
      .post('/api/officer/students/import/confirm')
      .set('x-csrf-token', officer.csrf)
      .attach('file', officerCsv, { filename: 'o.csv', contentType: 'text/csv' });
    expect(offConfirm.status).toBe(201);
    expect(offConfirm.body.importedCount).toBe(1);

    // Super Admin preview & confirm -> audit_log attributed to saId
    expect(
      (
        await sa.agent
          .post('/api/officer/students/import/preview')
          .set('x-csrf-token', sa.csrf)
          .attach('file', saCsv, { filename: 'sa.csv', contentType: 'text/csv' })
      ).status,
    ).toBe(200);
    const saConfirm = await sa.agent
      .post('/api/officer/students/import/confirm')
      .set('x-csrf-token', sa.csrf)
      .attach('file', saCsv, { filename: 'sa.csv', contentType: 'text/csv' });
    expect(saConfirm.status).toBe(201);
    expect(saConfirm.body.importedCount).toBe(1);

    const logs = await db.query<{ actor_id: string }>(
      "SELECT actor_id::text AS actor_id FROM audit_log WHERE action = 'students.csv_imported' ORDER BY id ASC",
    );
    expect(logs.rows.map((r) => r.actor_id)).toEqual([officerId, saId]);

    // Demo mode blocks confirm for Super Admin as well while keeping preview working
    const demoApp = createApp({
      db,
      env: { ...baseEnv, DEMO_MODE: true },
      mailer,
      verifyTurnstile: async () => ({ success: true }),
      rateLimits: { loginMax: 200, resetMax: 200, tokenMax: 200, apiMax: 2000 },
    });
    const saDemo = await loginOn(demoApp, 'sa.csv@fake.edu');
    const demoCsv = Buffer.from(
      `${header}Demo Import,demo.imp@student-fake.edu,2026UCS203,B.Sc. Computer Science,unaided,2026,7.5,0\n`,
      'utf8',
    );
    expect(
      (
        await saDemo.agent
          .post('/api/officer/students/import/preview')
          .set('x-csrf-token', saDemo.csrf)
          .attach('file', demoCsv, { filename: 'd.csv', contentType: 'text/csv' })
      ).status,
    ).toBe(200);
    expect(
      (
        await saDemo.agent
          .post('/api/officer/students/import/confirm')
          .set('x-csrf-token', saDemo.csrf)
          .attach('file', demoCsv, { filename: 'd.csv', contentType: 'text/csv' })
      ).status,
    ).toBe(403);
  });
});
