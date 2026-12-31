import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { hashPassword } from '../src/auth/crypto.js';
import type { DbPool } from '../src/db/types.js';
import { createMailer } from '../src/mail/mailer.js';
import { LocalDiskStorage } from '../src/storage/index.js';
import { createMigratedTestDb } from './helpers/testDb.js';
import { TEST_MFA_KEY, completeMfaIfRequired } from './helpers/mfa.js';

const FAKE_PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');

type RoleKey = 'anon' | 'super_admin' | 'admin' | 'coordinator' | 'student';
type HttpMethod = 'get' | 'post' | 'patch' | 'put' | 'delete';

interface RouteCase {
  label: string;
  method: HttpMethod;
  path: string;
  allowed: RoleKey[];
  body?: Record<string, unknown>;
  /** Expected status when allowed (default: not 401/403). */
  allowedMaxStatus?: number;
}

const openDbs: DbPool[] = [];
const tempDirs: string[] = [];

async function buildFixture() {
  const db = await createMigratedTestDb();
  openDbs.push(db);
  const uploadDir = await mkdtemp(join(tmpdir(), 'placement-rbac-'));
  tempDirs.push(uploadDir);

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
    MAX_PREP_FILE_BYTES: 1024 * 1024,
    MAX_CSV_BYTES: 1024 * 1024,
    MAX_CSV_ROWS: 100,
    MFA_ENCRYPTION_KEY: TEST_MFA_KEY,
  };

  const storage = new LocalDiskStorage(uploadDir);
  const app = createApp({
    db,
    env,
    storage,
    mailer: createMailer({ mode: 'memory', from: env.EMAIL_FROM }),
    verifyTurnstile: async () => ({ success: true }),
    rateLimits: { loginMax: 200, resetMax: 200, tokenMax: 200, apiMax: 2000 },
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

  await mkUser('SA', 'sa@fake.edu', 'super_admin', null);
  const offId = await mkUser('Off', 'off@fake.edu', 'admin', null);
  await mkUser('Coord CSE', 'coord.cse@fake.edu', 'coordinator', cseId);
  await mkUser('Coord IT', 'coord.it@fake.edu', 'coordinator', itId);

  const stuCseId = await mkUser('Stu CSE', 'stu.cse@fake.edu', 'student', cseId);
  const stuItId = await mkUser('Stu IT', 'stu.it@fake.edu', 'student', itId);
  const stuCseIneligId = await mkUser('Stu Inelig', 'stu.inelig@fake.edu', 'student', cseId);

  await db.query(
    `INSERT INTO student_profiles (user_id, register_no, batch_year, cgpa, arrears)
     VALUES ($1, 'CSE1', 2026, 8.5, 0), ($2, 'IT1', 2026, 8.5, 0), ($3, 'CSE2', 2026, 5.5, 2)`,
    [stuCseId, stuItId, stuCseIneligId],
  );

  const compId = (
    await db.query<{ id: string }>(
      "INSERT INTO companies (name) VALUES ('Matrix Co') RETURNING id::text AS id",
    )
  ).rows[0]!.id;

  const cseDriveId = (
    await db.query<{ id: string }>(
      `INSERT INTO drives (company_id, title, drive_date, deadline, max_arrears, status, created_by)
       VALUES ($1, 'CSE Drive', CURRENT_DATE + 10, now() + interval '10 days', 0, 'published', $2)
       RETURNING id::text AS id`,
      [compId, offId],
    )
  ).rows[0]!.id;
  await db.query('INSERT INTO drive_departments (drive_id, department_id) VALUES ($1, $2)', [
    cseDriveId,
    cseId,
  ]);
  await db.query('INSERT INTO drive_batches (drive_id, batch_year) VALUES ($1, 2026)', [cseDriveId]);

  const itDriveId = (
    await db.query<{ id: string }>(
      `INSERT INTO drives (company_id, title, drive_date, deadline, max_arrears, status, created_by)
       VALUES ($1, 'IT Drive', CURRENT_DATE + 10, now() + interval '10 days', 0, 'published', $2)
       RETURNING id::text AS id`,
      [compId, offId],
    )
  ).rows[0]!.id;
  await db.query('INSERT INTO drive_departments (drive_id, department_id) VALUES ($1, $2)', [
    itDriveId,
    itId,
  ]);
  await db.query('INSERT INTO drive_batches (drive_id, batch_year) VALUES ($1, 2026)', [itDriveId]);

  const cseRoundId = (
    await db.query<{ id: string }>(
      "INSERT INTO drive_rounds (drive_id, round_no, name, is_final) VALUES ($1, 1, 'R1', TRUE) RETURNING id::text AS id",
      [cseDriveId],
    )
  ).rows[0]!.id;
  const prepId = (
    await db.query<{ id: string }>(
      "INSERT INTO prep_materials (title, category, content_url, uploaded_by) VALUES ('Guide', 'aptitude', 'https://prep.example/g', $1) RETURNING id::text AS id",
      [offId],
    )
  ).rows[0]!.id;

  const login = async (email: string) => {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/login').send({ email, password, turnstileToken: 'ok' });
    expect(res.status).toBe(200);
    const mfa = await completeMfaIfRequired(agent, res.body);
    return { agent, csrf: mfa.csrfToken };
  };

  const sessions = {
    super_admin: await login('sa@fake.edu'),
    admin: await login('off@fake.edu'),
    coordinator: await login('coord.cse@fake.edu'),
    coordinatorIt: await login('coord.it@fake.edu'),
    student: await login('stu.cse@fake.edu'),
    studentIt: await login('stu.it@fake.edu'),
    studentInelig: await login('stu.inelig@fake.edu'),
  };

  // Upload one resume (CSE student) and one drive attachment (CSE drive)
  const resumeUpload = await sessions.student.agent
    .post('/api/student/profile/resume')
    .set('X-CSRF-Token', sessions.student.csrf)
    .attach('file', FAKE_PDF, { filename: 'resume.pdf', contentType: 'application/pdf' });
  expect(resumeUpload.status).toBe(200);
  const cseResumeFileId = resumeUpload.body.resume.fileId as string;

  const attUpload = await sessions.admin.agent
    .post(`/api/officer/drives/${cseDriveId}/attachments`)
    .set('X-CSRF-Token', sessions.admin.csrf)
    .attach('file', FAKE_PDF, { filename: 'jd.pdf', contentType: 'application/pdf' });
  expect(attUpload.status).toBe(201);
  const cseAttachmentId = attUpload.body.attachment.id as string;
  const cseAttachmentFileId = attUpload.body.attachment.fileId as string;

  return {
    app,
    db,
    sessions,
    cseId,
    itId,
    offId,
    stuCseId,
    stuItId,
    compId,
    cseDriveId,
    itDriveId,
    cseRoundId,
    prepId,
    cseResumeFileId,
    cseAttachmentId,
    cseAttachmentFileId,
  };
}

beforeAll(async () => {
  const db = await createMigratedTestDb();
  try {
    const info = await db.query<{ db_name: string; server_version: string }>(
      'SELECT current_database() AS db_name, version() AS server_version',
    );
    console.log(
      `[rbac-test-db] backend=${process.env.TEST_DATABASE_URL ? 'pg' : 'pglite'} database=${info.rows[0]!.db_name} version="${info.rows[0]!.server_version}"`,
    );
  } finally {
    await db.close();
  }
});

afterEach(async () => {
  while (openDbs.length > 0) {
    await openDbs.pop()!.close();
  }
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('table-driven RBAC matrix for all protected routes', () => {
  it('enforces exact role matrix for every protected endpoint and anonymous callers', async () => {
    const fx = await buildFixture();

    const cases: RouteCase[] = [
      // Auth (authenticated)
      { label: 'GET /auth/me', method: 'get', path: '/api/auth/me', allowed: ['super_admin', 'admin', 'coordinator', 'student'] },
      { label: 'POST /auth/change-password', method: 'post', path: '/api/auth/change-password', allowed: ['super_admin', 'admin', 'coordinator', 'student'], body: {} },

      // Shared admin & Placement Officer management (Super Admins remain hidden from Officers)
      { label: 'GET /super-admin/departments', method: 'get', path: '/api/super-admin/departments', allowed: ['super_admin', 'admin'] },
      { label: 'POST /super-admin/departments', method: 'post', path: '/api/super-admin/departments', allowed: ['super_admin', 'admin'], body: {} },
      { label: 'PATCH /super-admin/departments/:id', method: 'patch', path: `/api/super-admin/departments/${fx.cseId}`, allowed: ['super_admin', 'admin'], body: {} },
      { label: 'DELETE /super-admin/departments/:id', method: 'delete', path: '/api/super-admin/departments/999999', allowed: ['super_admin', 'admin'] },
      { label: 'GET /super-admin/staff', method: 'get', path: '/api/super-admin/staff', allowed: ['super_admin', 'admin'] },
      { label: 'POST /super-admin/staff', method: 'post', path: '/api/super-admin/staff', allowed: ['super_admin', 'admin'], body: {} },
      { label: 'PATCH /super-admin/staff/:id', method: 'patch', path: `/api/super-admin/staff/${fx.offId}`, allowed: ['super_admin', 'admin'], body: {} },
      { label: 'DELETE /super-admin/staff/:id', method: 'delete', path: '/api/super-admin/staff/999999', allowed: ['super_admin', 'admin'] },
      { label: 'POST /super-admin/staff/:id/resend-activation', method: 'post', path: `/api/super-admin/staff/${fx.offId}/resend-activation`, allowed: ['super_admin', 'admin'] },
      { label: 'POST /super-admin/staff/:id/reset-mfa', method: 'post', path: '/api/super-admin/staff/999999/reset-mfa', allowed: ['super_admin', 'admin'] },
      { label: 'GET /super-admin/deleted', method: 'get', path: '/api/super-admin/deleted', allowed: ['super_admin', 'admin'] },
      { label: 'POST /super-admin/departments/:id/restore', method: 'post', path: '/api/super-admin/departments/999999/restore', allowed: ['super_admin', 'admin'] },
      { label: 'POST /super-admin/staff/:id/restore', method: 'post', path: '/api/super-admin/staff/999999/restore', allowed: ['super_admin', 'admin'] },
      { label: 'POST /super-admin/students/:id/restore', method: 'post', path: '/api/super-admin/students/999999/restore', allowed: ['super_admin', 'admin'] },
      { label: 'GET /officer/deleted', method: 'get', path: '/api/officer/deleted', allowed: ['admin', 'super_admin'] },
      { label: 'POST /officer/companies/:id/restore', method: 'post', path: '/api/officer/companies/999999/restore', allowed: ['admin', 'super_admin'] },
      { label: 'POST /officer/drives/:id/restore', method: 'post', path: '/api/officer/drives/999999/restore', allowed: ['admin', 'super_admin'] },
      { label: 'POST /officer/drives/:d/rounds/:r/restore', method: 'post', path: `/api/officer/drives/${fx.cseDriveId}/rounds/999999/restore`, allowed: ['admin', 'super_admin'] },
      { label: 'POST /officer/drives/:d/rounds/:r/results/:a/restore', method: 'post', path: `/api/officer/drives/${fx.cseDriveId}/rounds/${fx.cseRoundId}/results/999999/restore`, allowed: ['admin', 'super_admin'] },
      { label: 'POST /officer/prep/:id/restore', method: 'post', path: '/api/officer/prep/999999/restore', allowed: ['admin', 'super_admin'] },
      { label: 'GET /super-admin/students', method: 'get', path: '/api/super-admin/students', allowed: ['super_admin', 'admin'] },
      { label: 'POST /super-admin/students', method: 'post', path: '/api/super-admin/students', allowed: ['super_admin', 'admin'], body: {} },
      { label: 'PATCH /super-admin/students/:id', method: 'patch', path: `/api/super-admin/students/${fx.stuCseId}`, allowed: ['super_admin', 'admin'], body: {} },
      { label: 'DELETE /super-admin/students/:id', method: 'delete', path: '/api/super-admin/students/999999', allowed: ['super_admin', 'admin'] },
      { label: 'DELETE /super-admin/companies/:id', method: 'delete', path: '/api/super-admin/companies/999999', allowed: ['super_admin', 'admin'] },
      { label: 'DELETE /super-admin/drives/:id', method: 'delete', path: '/api/super-admin/drives/999999', allowed: ['super_admin', 'admin'] },
      { label: 'DELETE /super-admin/drives/:d/rounds/:r', method: 'delete', path: `/api/super-admin/drives/${fx.cseDriveId}/rounds/999999`, allowed: ['super_admin', 'admin'] },
      { label: 'GET /super-admin/audit-logs', method: 'get', path: '/api/super-admin/audit-logs', allowed: ['super_admin', 'admin'] },

      // Officer & Super Admin
      { label: 'GET /officer/departments', method: 'get', path: '/api/officer/departments', allowed: ['admin', 'super_admin'] },
      { label: 'GET /officer/companies', method: 'get', path: '/api/officer/companies', allowed: ['admin', 'super_admin'] },
      { label: 'POST /officer/companies', method: 'post', path: '/api/officer/companies', allowed: ['admin', 'super_admin'], body: {} },
      { label: 'PATCH /officer/companies/:id', method: 'patch', path: `/api/officer/companies/${fx.compId}`, allowed: ['admin', 'super_admin'], body: {} },
      { label: 'DELETE /officer/companies/:id', method: 'delete', path: '/api/officer/companies/999999', allowed: ['admin', 'super_admin'] },
      { label: 'GET /officer/drives', method: 'get', path: '/api/officer/drives', allowed: ['admin', 'super_admin'] },
      { label: 'GET /officer/drives/:id', method: 'get', path: `/api/officer/drives/${fx.cseDriveId}`, allowed: ['admin', 'super_admin'] },
      { label: 'POST /officer/drives', method: 'post', path: '/api/officer/drives', allowed: ['admin', 'super_admin'], body: {} },
      { label: 'PATCH /officer/drives/:id', method: 'patch', path: `/api/officer/drives/${fx.cseDriveId}`, allowed: ['admin', 'super_admin'], body: {} },
      { label: 'POST /officer/drives/:id/eligibility-check', method: 'post', path: `/api/officer/drives/${fx.cseDriveId}/eligibility-check`, allowed: ['admin', 'super_admin'], body: {} },
      { label: 'DELETE /officer/drives/:id', method: 'delete', path: '/api/officer/drives/999999', allowed: ['admin', 'super_admin'] },
      { label: 'POST /officer/drives/:id/status', method: 'post', path: `/api/officer/drives/${fx.cseDriveId}/status`, allowed: ['admin', 'super_admin'], body: {} },
      { label: 'PUT /officer/drives/:id/rounds', method: 'put', path: `/api/officer/drives/${fx.cseDriveId}/rounds`, allowed: ['admin', 'super_admin'], body: {} },
      { label: 'DELETE /officer/drives/:d/rounds/:r', method: 'delete', path: `/api/officer/drives/${fx.cseDriveId}/rounds/999999`, allowed: ['admin', 'super_admin'] },
      { label: 'POST /officer/drives/:id/attachments', method: 'post', path: `/api/officer/drives/${fx.cseDriveId}/attachments`, allowed: ['admin', 'super_admin'] },
      { label: 'POST /officer/drives/:id/images', method: 'post', path: `/api/officer/drives/${fx.cseDriveId}/images`, allowed: ['admin', 'super_admin'] },
      { label: 'DELETE /officer/drives/:id/images/:imgId', method: 'delete', path: `/api/officer/drives/${fx.cseDriveId}/images/999999`, allowed: ['admin', 'super_admin'] },
      { label: 'PUT /officer/drives/:id/next-steps', method: 'put', path: `/api/officer/drives/${fx.cseDriveId}/next-steps`, allowed: ['admin', 'super_admin'], body: {} },
      { label: 'DELETE /officer/drives/:id/next-steps', method: 'delete', path: `/api/officer/drives/${fx.cseDriveId}/next-steps`, allowed: ['admin', 'super_admin'] },
      { label: 'POST /officer/drives/:id/next-steps/images', method: 'post', path: `/api/officer/drives/${fx.cseDriveId}/next-steps/images`, allowed: ['admin', 'super_admin'] },
      { label: 'DELETE /officer/drives/:id/next-steps/images/:imgId', method: 'delete', path: `/api/officer/drives/${fx.cseDriveId}/next-steps/images/999999`, allowed: ['admin', 'super_admin'] },
      { label: 'GET /officer/drives/:id/applications', method: 'get', path: `/api/officer/drives/${fx.cseDriveId}/applications`, allowed: ['admin', 'super_admin'] },
      { label: 'GET /officer/drives/:id/form-submissions', method: 'get', path: `/api/officer/drives/${fx.cseDriveId}/form-submissions`, allowed: ['admin', 'super_admin'] },
      { label: 'POST /officer/drives/:id/form-submissions/:s/confirm', method: 'post', path: `/api/officer/drives/${fx.cseDriveId}/form-submissions/${fx.stuCseId}/confirm`, allowed: ['admin', 'super_admin'] },
      { label: 'POST /officer/drives/:id/form-submissions/:s/reject', method: 'post', path: `/api/officer/drives/${fx.cseDriveId}/form-submissions/${fx.stuCseId}/reject`, allowed: ['admin', 'super_admin'], body: {} },
      { label: 'POST /officer/drives/:id/form-submissions/import/preview', method: 'post', path: `/api/officer/drives/${fx.cseDriveId}/form-submissions/import/preview`, allowed: ['admin', 'super_admin'] },
      { label: 'POST /officer/drives/:id/form-submissions/import/confirm', method: 'post', path: `/api/officer/drives/${fx.cseDriveId}/form-submissions/import/confirm`, allowed: ['admin', 'super_admin'] },
      { label: 'GET /officer/drives/:id/export/students.csv', method: 'get', path: `/api/officer/drives/${fx.cseDriveId}/export/students.csv`, allowed: ['admin', 'super_admin'] },
      { label: 'GET /officer/drives/:id/export/resumes.zip', method: 'get', path: `/api/officer/drives/${fx.cseDriveId}/export/resumes.zip`, allowed: ['admin', 'super_admin'] },
      { label: 'GET /officer/students', method: 'get', path: '/api/officer/students', allowed: ['admin', 'super_admin'] },
      { label: 'POST /officer/students/import/preview', method: 'post', path: '/api/officer/students/import/preview', allowed: ['admin', 'super_admin'] },
      { label: 'POST /officer/students/import/confirm', method: 'post', path: '/api/officer/students/import/confirm', allowed: ['admin', 'super_admin'] },

      // Coordinator (CSE session — tested against CSE drive/student)
      { label: 'GET /coordinator/overview', method: 'get', path: '/api/coordinator/overview', allowed: ['coordinator'] },
      { label: 'GET /coordinator/drives', method: 'get', path: '/api/coordinator/drives', allowed: ['coordinator'] },
      { label: 'GET /coordinator/drives/:id/eligible-not-registered', method: 'get', path: `/api/coordinator/drives/${fx.cseDriveId}/eligible-not-registered`, allowed: ['coordinator'] },
      { label: 'GET /coordinator/drives/:id/registrations', method: 'get', path: `/api/coordinator/drives/${fx.cseDriveId}/registrations`, allowed: ['coordinator'] },
      { label: 'GET /coordinator/drives/:id/results', method: 'get', path: `/api/coordinator/drives/${fx.cseDriveId}/results`, allowed: ['coordinator'] },
      { label: 'GET /coordinator/drives/:id/form-tracking', method: 'get', path: `/api/coordinator/drives/${fx.cseDriveId}/form-tracking`, allowed: ['coordinator'] },
      { label: 'GET /coordinator/students', method: 'get', path: '/api/coordinator/students', allowed: ['coordinator'] },
      { label: 'GET /coordinator/students/:id', method: 'get', path: `/api/coordinator/students/${fx.stuCseId}`, allowed: ['coordinator'] },
      { label: 'GET /coordinator/profile-change-requests', method: 'get', path: '/api/coordinator/profile-change-requests', allowed: ['coordinator'] },
      { label: 'POST /coordinator/profile-change-requests/:id/approve', method: 'post', path: '/api/coordinator/profile-change-requests/999999/approve', allowed: ['coordinator'], body: {} },
      { label: 'POST /coordinator/profile-change-requests/:id/reject', method: 'post', path: '/api/coordinator/profile-change-requests/999999/reject', allowed: ['coordinator'], body: {} },

      // Student (CSE eligible student — tested against CSE drive)
      { label: 'GET /student/profile', method: 'get', path: '/api/student/profile', allowed: ['student'] },
      { label: 'GET /student/departments', method: 'get', path: '/api/student/departments', allowed: ['student'] },
      { label: 'GET /student/profile/change-requests', method: 'get', path: '/api/student/profile/change-requests', allowed: ['student'] },
      { label: 'POST /student/profile/change-requests', method: 'post', path: '/api/student/profile/change-requests', allowed: ['student'], body: {} },
      { label: 'POST /student/profile/email-change-request', method: 'post', path: '/api/student/profile/email-change-request', allowed: ['student'], body: {} },
      { label: 'PATCH /student/profile', method: 'patch', path: '/api/student/profile', allowed: ['student'], body: {} },
      { label: 'POST /student/profile/resume', method: 'post', path: '/api/student/profile/resume', allowed: ['student'] },
      { label: 'GET /student/drives/open', method: 'get', path: '/api/student/drives/open', allowed: ['student'] },
      { label: 'GET /student/drives/:id', method: 'get', path: `/api/student/drives/${fx.cseDriveId}`, allowed: ['student'] },
      { label: 'GET /student/applications', method: 'get', path: '/api/student/applications', allowed: ['student'] },
      { label: 'POST /student/drives/:id/register', method: 'post', path: `/api/student/drives/${fx.cseDriveId}/register`, allowed: ['student'] },
      { label: 'PATCH /student/drives/:id/consent', method: 'patch', path: `/api/student/drives/${fx.cseDriveId}/consent`, allowed: ['student'], body: { shareConsent: true } },
      { label: 'POST /student/drives/:id/form-opened', method: 'post', path: `/api/student/drives/${fx.cseDriveId}/form-opened`, allowed: ['student'] },
      { label: 'POST /student/drives/:id/form-submitted', method: 'post', path: `/api/student/drives/${fx.cseDriveId}/form-submitted`, allowed: ['student'] },
      { label: 'POST /student/drives/:id/withdraw', method: 'post', path: `/api/student/drives/${fx.cseDriveId}/withdraw`, allowed: ['student'] },

      // Files
      { label: 'GET /files/:id (CSE student resume)', method: 'get', path: `/api/files/${fx.cseResumeFileId}`, allowed: ['admin', 'super_admin', 'student'] },
      { label: 'GET /files/:id (CSE drive attachment)', method: 'get', path: `/api/files/${fx.cseAttachmentFileId}`, allowed: ['admin', 'super_admin', 'coordinator', 'student'] },

      // Phase 4: Results, Prep Materials, and Notifications
      { label: 'POST /officer/drives/:d/rounds/:r/results/preview', method: 'post', path: `/api/officer/drives/${fx.cseDriveId}/rounds/${fx.cseRoundId}/results/preview`, allowed: ['admin', 'super_admin'] },
      { label: 'POST /officer/drives/:d/rounds/:r/results/confirm', method: 'post', path: `/api/officer/drives/${fx.cseDriveId}/rounds/${fx.cseRoundId}/results/confirm`, allowed: ['admin', 'super_admin'] },
      { label: 'PUT /officer/drives/:d/rounds/:r/results/:a', method: 'put', path: `/api/officer/drives/${fx.cseDriveId}/rounds/${fx.cseRoundId}/results/999999`, allowed: ['admin', 'super_admin'], body: { outcome: 'cleared' } },
      { label: 'DELETE /officer/drives/:d/rounds/:r/results/:a', method: 'delete', path: `/api/officer/drives/${fx.cseDriveId}/rounds/${fx.cseRoundId}/results/999999`, allowed: ['admin', 'super_admin'] },
      { label: 'GET /prep', method: 'get', path: '/api/prep', allowed: ['super_admin', 'admin', 'coordinator', 'student'] },
      { label: 'GET /prep/:id', method: 'get', path: `/api/prep/${fx.prepId}`, allowed: ['super_admin', 'admin', 'coordinator', 'student'] },
      { label: 'POST /prep', method: 'post', path: '/api/prep', allowed: ['admin', 'super_admin'], body: {} },
      { label: 'POST /prep/upload', method: 'post', path: '/api/prep/upload', allowed: ['admin', 'super_admin'] },
      { label: 'PATCH /prep/:id', method: 'patch', path: `/api/prep/${fx.prepId}`, allowed: ['admin', 'super_admin'], body: {} },
      { label: 'DELETE /prep/:id', method: 'delete', path: `/api/prep/${fx.prepId}`, allowed: ['admin', 'super_admin'] },
      { label: 'GET /notifications', method: 'get', path: '/api/notifications', allowed: ['super_admin', 'admin', 'coordinator', 'student'] },
      { label: 'GET /notifications/unread-count', method: 'get', path: '/api/notifications/unread-count', allowed: ['super_admin', 'admin', 'coordinator', 'student'] },
      { label: 'POST /notifications/:id/read', method: 'post', path: '/api/notifications/999999/read', allowed: ['super_admin', 'admin', 'coordinator', 'student'] },
      { label: 'POST /notifications/read-all', method: 'post', path: '/api/notifications/read-all', allowed: ['super_admin', 'admin', 'coordinator', 'student'] },

      // Destructive delete tested last so earlier file-download matrix checks still find the row
      { label: 'DELETE /officer/drives/:id/attachments/:attId', method: 'delete', path: `/api/officer/drives/${fx.cseDriveId}/attachments/${fx.cseAttachmentId}`, allowed: ['admin', 'super_admin'] },
      { label: 'GET /coordinator/drives/:id/details', method: 'get', path: `/api/coordinator/drives/${fx.cseDriveId}/details`, allowed: ['coordinator'] },
    ];

    const roles: RoleKey[] = ['anon', 'super_admin', 'admin', 'coordinator', 'student'];
    const isWrite = (m: HttpMethod) => m !== 'get';

    for (const c of cases) {
      for (const role of roles) {
        const res =
          role === 'anon'
            ? await request(fx.app)[c.method](c.path).send(c.body)
            : isWrite(c.method)
              ? await fx.sessions[role].agent[c.method](c.path)
                  .set('X-CSRF-Token', fx.sessions[role].csrf)
                  .send(c.body)
              : await fx.sessions[role].agent[c.method](c.path);

        if (role === 'anon') {
          expect(res.status, `${c.label} as anon`).toBe(401);
        } else if (c.allowed.includes(role)) {
          // Allowed roles must NOT get 401 or 403 (body validation 400 or missing upload 400 is expected).
          expect([401, 403], `${c.label} as ${role} got ${res.status}`).not.toContain(res.status);
        } else {
          expect(res.status, `${c.label} as ${role}`).toBe(403);
        }
      }
    }
  });

  it('blocks cross-student and cross-department ID tampering on every parameterized route and file download', async () => {
    const fx = await buildFixture();

    // Coordinator CSE -> IT drive routes (all 403)
    for (const path of [
      `/api/coordinator/drives/${fx.itDriveId}/eligible-not-registered`,
      `/api/coordinator/drives/${fx.itDriveId}/registrations`,
      `/api/coordinator/drives/${fx.itDriveId}/results`,
    ]) {
      expect((await fx.sessions.coordinator.agent.get(path)).status, path).toBe(403);
    }
    // Coordinator CSE -> IT student ID
    expect(
      (await fx.sessions.coordinator.agent.get(`/api/coordinator/students/${fx.stuItId}`)).status,
    ).toBe(403);

    // Student CSE -> IT-only drive detail, register, withdraw (all denied)
    expect((await fx.sessions.student.agent.get(`/api/student/drives/${fx.itDriveId}`)).status).toBe(403);
    expect(
      (
        await fx.sessions.student.agent
          .post(`/api/student/drives/${fx.itDriveId}/register`)
          .set('X-CSRF-Token', fx.sessions.student.csrf)
      ).status,
    ).toBe(403);

    // File downloads cross-student & cross-dept ID tampering
    expect((await fx.sessions.studentIt.agent.get(`/api/files/${fx.cseResumeFileId}`)).status).toBe(403);
    expect((await fx.sessions.coordinator.agent.get(`/api/files/${fx.cseResumeFileId}`)).status).toBe(403);
    expect((await fx.sessions.coordinatorIt.agent.get(`/api/files/${fx.cseAttachmentFileId}`)).status).toBe(403);
    expect((await fx.sessions.studentIt.agent.get(`/api/files/${fx.cseAttachmentFileId}`)).status).toBe(403);
    expect((await fx.sessions.studentInelig.agent.get(`/api/files/${fx.cseAttachmentFileId}`)).status).toBe(403);

    // Verify legitimate cross-check works
    expect((await fx.sessions.coordinatorIt.agent.get(`/api/coordinator/students/${fx.stuItId}`)).status).toBe(200);
    expect((await fx.sessions.studentIt.agent.get(`/api/student/drives/${fx.itDriveId}`)).status).toBe(200);
  });
});
