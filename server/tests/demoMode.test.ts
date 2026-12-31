import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { hashPassword } from '../src/auth/crypto.js';
import type { DbPool } from '../src/db/types.js';
import { createMailer } from '../src/mail/mailer.js';
import { enqueueDrivePublishedNotifications } from '../src/notifications/enqueue.js';
import { createMigratedTestDb } from './helpers/testDb.js';
import { TEST_MFA_KEY, completeMfaIfRequired } from './helpers/mfa.js';

const FAKE_PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');
const CSV_HEADERS = 'name,email,register_no,course_name,stream,batch_year,cgpa,arrears\n';
const VALID_CSV = `${CSV_HEADERS}Demo User,demo.csv@student-fake.edu,2026UCS999,B.Sc. Computer Science,unaided,2026,8.0,0\n`;

const openDbs: DbPool[] = [];

async function setupDemoWorld() {
  const db = await createMigratedTestDb();
  openDbs.push(db);

  const mailer = createMailer({ mode: 'disabled', from: 'Demo <noreply@example.edu>' });
  const env: CreateAppOptions['env'] = {
    APP_BASE_URL: 'https://demo.example',
    TRUST_PROXY: true,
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
    EMAIL_MODE: 'disabled',
    EMAIL_FROM: 'Demo <noreply@example.edu>',
    SMTP_PORT: 587,
    SMTP_SECURE: false,
    UPLOAD_DIR: './should-never-be-created-in-demo',
    MAX_RESUME_BYTES: 1024 * 1024,
    MAX_FORM_PROOF_BYTES: 1024 * 1024,
    MAX_ATTACHMENT_BYTES: 1024 * 1024,
    MAX_PREP_FILE_BYTES: 1024 * 1024,
    MAX_CSV_BYTES: 1024 * 1024,
    MAX_CSV_ROWS: 100,
    DEMO_MODE: true,
    UPLOADS_ENABLED: false,
    CRON_SECRET: 'test-cron-secret-value-1234',
    MFA_ENCRYPTION_KEY: TEST_MFA_KEY,
  };

  const app = createApp({
    db,
    env,
    mailer,
    verifyTurnstile: async () => ({ success: true }),
    rateLimits: { loginMax: 200, resetMax: 200, tokenMax: 200, apiMax: 2000 },
  });

  const deptId = (
    await db.query<{ id: number }>(
      `INSERT INTO departments (code, name, stream)
       VALUES ('U-CS', 'B.Sc. Computer Science (Unaided)', 'unaided')
       RETURNING id`,
    )
  ).rows[0]!.id;

  const password = 'ValidDemoPassword!2026';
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

  await mkUser('Demo Super Admin', 'sa@fake.edu', 'super_admin', null);
  const officerId = await mkUser('Demo Officer', 'officer@fake.edu', 'admin', null);
  const studentId = await mkUser('Demo Student', 'student@fake.edu', 'student', deptId);
  await db.query(
    `INSERT INTO student_profiles (user_id, register_no, batch_year, cgpa, arrears)
     VALUES ($1, '2026UCS001', 2026, 8.2, 0)`,
    [studentId],
  );

  const companyId = (
    await db.query<{ id: string }>(
      "INSERT INTO companies (name) VALUES ('Demo Corp') RETURNING id::text AS id",
    )
  ).rows[0]!.id;

  const driveId = (
    await db.query<{ id: string }>(
      `INSERT INTO drives (
         company_id, title, drive_date, deadline, status, registration_type, registration_url, created_by
       )
       VALUES (
         $1, 'External Form Intern', CURRENT_DATE + 15, now() + interval '10 days',
         'published', 'company_form', 'https://demo.example/apply', $2
       )
       RETURNING id::text AS id`,
      [companyId, officerId],
    )
  ).rows[0]!.id;

  await db.query('INSERT INTO drive_departments (drive_id, department_id) VALUES ($1, $2)', [
    driveId,
    deptId,
  ]);
  await db.query('INSERT INTO drive_batches (drive_id, batch_year) VALUES ($1, 2026)', [driveId]);

  const login = async (email: string) => {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/login').send({ email, password, turnstileToken: 'ok' });
    expect(res.status).toBe(200);
    const mfa = await completeMfaIfRequired(agent, res.body);
    return { agent, csrf: mfa.csrfToken };
  };

  return { db, app, mailer, officerId, studentId, driveId, login };
}

afterEach(async () => {
  while (openDbs.length > 0) {
    await openDbs.pop()!.close();
  }
});

describe('Vercel demo mode, uploads off, email off, and cron cleanup', () => {
  it('exposes /api/config flags and blocks uploads and company-form submission when UPLOADS_ENABLED=false', async () => {
    const { app, driveId, login } = await setupDemoWorld();
    const cfg = await request(app).get('/api/config');
    expect(cfg.status).toBe(200);
    expect(cfg.body).toEqual({
      demoMode: true,
      uploadsEnabled: false,
      emailEnabled: false,
    });

    const student = await login('student@fake.edu');
    const officer = await login('officer@fake.edu');

    expect(
      (
        await student.agent
          .post('/api/student/profile/resume')
          .set('x-csrf-token', student.csrf)
          .attach('file', FAKE_PDF, { filename: 'cv.pdf', contentType: 'application/pdf' })
      ).status,
    ).toBe(403);

    expect(
      (
        await student.agent
          .post(`/api/student/drives/${driveId}/form-submitted`)
          .set('x-csrf-token', student.csrf)
          .field('shareConsent', 'true')
          .attach('file', FAKE_PDF, { filename: 'proof.pdf', contentType: 'application/pdf' })
      ).status,
    ).toBe(403);

    expect(
      (
        await officer.agent
          .post(`/api/officer/drives/${driveId}/attachments`)
          .set('x-csrf-token', officer.csrf)
          .attach('file', FAKE_PDF, { filename: 'jd.pdf', contentType: 'application/pdf' })
      ).status,
    ).toBe(403);

    expect(
      (
        await officer.agent
          .post('/api/prep/upload')
          .set('x-csrf-token', officer.csrf)
          .field('title', 'Notes')
          .field('category', 'aptitude')
          .attach('file', FAKE_PDF, { filename: 'notes.pdf', contentType: 'application/pdf' })
      ).status,
    ).toBe(403);
  });

  it('keeps CSV preview working while blocking CSV import confirmation and shared account changes/deletes', async () => {
    const { app, studentId, officerId, login } = await setupDemoWorld();
    const officer = await login('officer@fake.edu');
    const student = await login('student@fake.edu');
    const sa = await login('sa@fake.edu');

    // CSV preview still works
    const previewRes = await officer.agent
      .post('/api/officer/students/import/preview')
      .set('x-csrf-token', officer.csrf)
      .attach('file', Buffer.from(VALID_CSV, 'utf8'), {
        filename: 'students.csv',
        contentType: 'text/csv',
      });
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.canConfirm).toBe(true);

    // CSV import confirmation blocked in demo mode
    const confirmRes = await officer.agent
      .post('/api/officer/students/import/confirm')
      .set('x-csrf-token', officer.csrf)
      .attach('file', Buffer.from(VALID_CSV, 'utf8'), {
        filename: 'students.csv',
        contentType: 'text/csv',
      });
    expect(confirmRes.status).toBe(403);

    // Self-service password / email changes & resets blocked
    expect(
      (
        await student.agent
          .post('/api/auth/change-password')
          .set('x-csrf-token', student.csrf)
          .send({ currentPassword: 'ValidDemoPassword!2026', newPassword: 'AnotherLongPassword!2026' })
      ).status,
    ).toBe(403);

    expect(
      (
        await student.agent
          .post('/api/student/profile/email-change-request')
          .set('x-csrf-token', student.csrf)
          .send({ newEmail: 'changed@fake.edu' })
      ).status,
    ).toBe(403);

    expect(
      (
        await request(app)
          .post('/api/auth/password-reset/request')
          .send({ email: 'student@fake.edu', turnstileToken: 'ok' })
      ).status,
    ).toBe(403);

    // Super Admin account delete & edits blocked on shared logins
    expect(
      (await sa.agent.delete(`/api/super-admin/students/${studentId}`).set('x-csrf-token', sa.csrf))
        .status,
    ).toBe(403);
    expect(
      (
        await sa.agent
          .patch(`/api/super-admin/students/${studentId}`)
          .set('x-csrf-token', sa.csrf)
          .send({ email: 'hacked@fake.edu' })
      ).status,
    ).toBe(403);
    expect(
      (await sa.agent.delete(`/api/super-admin/staff/${officerId}`).set('x-csrf-token', sa.csrf))
        .status,
    ).toBe(403);
    expect(
      (
        await sa.agent
          .patch(`/api/super-admin/staff/${officerId}`)
          .set('x-csrf-token', sa.csrf)
          .send({ isActive: false })
      ).status,
    ).toBe(403);
    expect(
      (
        await sa.agent
          .post(`/api/super-admin/staff/${officerId}/resend-activation`)
          .set('x-csrf-token', sa.csrf)
      ).status,
    ).toBe(403);
  });

  it('still delivers in-app alerts when EMAIL_MODE=disabled and protects /api/internal/cleanup with CRON_SECRET', async () => {
    const { db, app, mailer, driveId, login } = await setupDemoWorld();

    // Silent disabled mailer does not throw or expose outbox
    await expect(
      mailer.sendMail({ to: 'x@fake.edu', subject: 'Test', text: 'Secret token' }),
    ).resolves.toBeUndefined();
    expect(mailer.getOutbox).toBeUndefined();

    // Enqueue drive-published notification directly (same path used when publishing)
    const count = await db.withTransaction((client) =>
      enqueueDrivePublishedNotifications(client, driveId),
    );
    expect(count).toBe(1);

    const student = await login('student@fake.edu');
    const alertsRes = await student.agent.get('/api/notifications');
    expect(alertsRes.status).toBe(200);
    expect(alertsRes.body.items).toHaveLength(1);
    expect(alertsRes.body.items[0].subject).toMatch(/External Form Intern/);

    // Cron cleanup route requires exact Bearer CRON_SECRET
    expect((await request(app).get('/api/internal/cleanup')).status).toBe(401);
    expect(
      (await request(app).get('/api/internal/cleanup').set('Authorization', 'Bearer wrong')).status,
    ).toBe(401);
    const okRes = await request(app)
      .get('/api/internal/cleanup')
      .set('Authorization', 'Bearer test-cron-secret-value-1234');
    expect(okRes.status).toBe(200);
    expect(okRes.body.status).toBe('ok');
  });
});
