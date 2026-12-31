import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import request from 'supertest';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { hashPassword } from '../src/auth/crypto.js';
import { FAKE_DEPARTMENTS } from '../src/db/seed.js';
import type { DbPool } from '../src/db/types.js';
import { createMailer } from '../src/mail/mailer.js';
import { NotificationWorker } from '../src/notifications/worker.js';
import { LocalDiskStorage } from '../src/storage/index.js';
import { createMigratedTestDb } from './helpers/testDb.js';
import { TEST_MFA_KEY, completeMfaIfRequired } from './helpers/mfa.js';

const FAKE_PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');
const FAKE_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

const openDbs: DbPool[] = [];
const tempDirs: string[] = [];

async function setupWorld(overrides?: {
  maxResumeBytes?: number;
  maxAttachmentBytes?: number;
  maxCsvBytes?: number;
  maxCsvRows?: number;
}) {
  const db = await createMigratedTestDb();
  openDbs.push(db);

  const uploadDir = await mkdtemp(join(tmpdir(), 'placement-uploads-'));
  tempDirs.push(uploadDir);

  const storage = new LocalDiskStorage(uploadDir);
  const mailer = createMailer({ mode: 'memory', from: 'Placement Test <noreply@example.edu>' });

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
    EMAIL_FROM: 'Placement Test <noreply@example.edu>',
    SMTP_PORT: 587,
    SMTP_SECURE: false,
    UPLOAD_DIR: uploadDir,
    MAX_RESUME_BYTES: overrides?.maxResumeBytes ?? 1024 * 1024,
    MAX_FORM_PROOF_BYTES: 1024 * 1024,
    MAX_ATTACHMENT_BYTES: overrides?.maxAttachmentBytes ?? 1024 * 1024,
    MAX_PREP_FILE_BYTES: 1024 * 1024,
    MAX_CSV_BYTES: overrides?.maxCsvBytes ?? 1024 * 1024,
    MAX_CSV_ROWS: overrides?.maxCsvRows ?? 50,
    MFA_ENCRYPTION_KEY: TEST_MFA_KEY,
  };

  const app = createApp({
    db,
    env,
    storage,
    mailer,
    verifyTurnstile: async () => ({ success: true }),
    rateLimits: { loginMax: 100, resetMax: 100, tokenMax: 100, apiMax: 1000 },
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

  const mkUser = async (opts: {
    name: string;
    email: string;
    role: 'super_admin' | 'admin' | 'coordinator' | 'student';
    departmentId: number | null;
  }) => {
    const res = await db.query<{ id: string }>(
      `INSERT INTO users (name, email, password_hash, role, department_id, must_change_password, is_active, activated_at)
       VALUES ($1, $2, $3, $4::user_role, $5, FALSE, TRUE, now())
       RETURNING id::text AS id`,
      [opts.name, opts.email, passwordHash, opts.role, opts.departmentId],
    );
    return res.rows[0]!.id;
  };

  const mkStudent = async (opts: {
    name: string;
    email: string;
    deptId: number;
    regNo: string;
    batchYear: number;
    cgpa: number;
    arrears: number;
  }) => {
    const id = await mkUser({
      name: opts.name,
      email: opts.email,
      role: 'student',
      departmentId: opts.deptId,
    });
    await db.query(
      `INSERT INTO student_profiles (user_id, register_no, batch_year, cgpa, arrears)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, opts.regNo, opts.batchYear, opts.cgpa, opts.arrears],
    );
    return id;
  };

  const superAdminId = await mkUser({
    name: 'SA',
    email: 'sa@fake.edu',
    role: 'super_admin',
    departmentId: null,
  });
  const officerId = await mkUser({
    name: 'Officer',
    email: 'officer@fake.edu',
    role: 'admin',
    departmentId: null,
  });
  const coordCseId = await mkUser({
    name: 'CSE Coord',
    email: 'coord.cse@fake.edu',
    role: 'coordinator',
    departmentId: cseId,
  });
  const coordItId = await mkUser({
    name: 'IT Coord',
    email: 'coord.it@fake.edu',
    role: 'coordinator',
    departmentId: itId,
  });

  const stuCse1Id = await mkStudent({
    name: 'Ananya',
    email: 'ananya@fake.edu',
    deptId: cseId,
    regNo: '2026CSE001',
    batchYear: 2026,
    cgpa: 8.8,
    arrears: 0,
  });
  const stuCse2Id = await mkStudent({
    name: 'Rohan',
    email: 'rohan@fake.edu',
    deptId: cseId,
    regNo: '2026CSE002',
    batchYear: 2026,
    cgpa: 6.2,
    arrears: 1,
  });
  const stuIt1Id = await mkStudent({
    name: 'Vikram',
    email: 'vikram@fake.edu',
    deptId: itId,
    regNo: '2026IT001',
    batchYear: 2026,
    cgpa: 8.5,
    arrears: 0,
  });

  const login = async (email: string) => {
    const agent = request.agent(app);
    const res = await agent
      .post('/api/auth/login')
      .send({ email, password, turnstileToken: 'ok' });
    expect(res.status).toBe(200);
    const mfa = await completeMfaIfRequired(agent, res.body);
    return { agent, csrf: mfa.csrfToken };
  };

  return {
    db,
    app,
    storage,
    mailer,
    uploadDir,
    cseId,
    itId,
    superAdminId,
    officerId,
    coordCseId,
    coordItId,
    stuCse1Id,
    stuCse2Id,
    stuIt1Id,
    login,
  };
}

beforeAll(async () => {
  const db = await createMigratedTestDb();
  try {
    const info = await db.query<{ db_name: string; server_version: string }>(
      'SELECT current_database() AS db_name, version() AS server_version',
    );
    console.log(
      `[api-test-db] backend=${process.env.TEST_DATABASE_URL ? 'pg' : 'pglite'} database=${info.rows[0]!.db_name} version="${info.rows[0]!.server_version}"`,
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

describe('Super Admin API & access guards', () => {
  it('manages departments, staff, activation links, session revocation on deactivate, and audit logs', async () => {
    const w = await setupWorld();
    const sa = await w.login('sa@fake.edu');
    const off = await w.login('officer@fake.edu');
    const coord = await w.login('coord.cse@fake.edu');
    const stu = await w.login('ananya@fake.edu');

    // Coordinator and student refused on every management route
    for (const s of [coord, stu]) {
      expect((await s.agent.get('/api/super-admin/departments')).status).toBe(403);
      expect((await s.agent.get('/api/super-admin/staff')).status).toBe(403);
      expect((await s.agent.get('/api/super-admin/audit-logs')).status).toBe(403);
    }
    // Officer can access management routes (Super Admin accounts remain hidden)
    expect((await off.agent.get('/api/super-admin/departments')).status).toBe(200);
    expect((await off.agent.get('/api/super-admin/staff')).status).toBe(200);
    expect((await off.agent.get('/api/super-admin/audit-logs')).status).toBe(200);

    // CSRF enforced on state-changing super-admin route
    expect(
      (await sa.agent.post('/api/super-admin/departments').send({ departmentName: 'Electronics', name: 'B.Sc. Electronics', stream: 'unaided' })).status,
    ).toBe(403);

    // Create & update department (code auto-generated and hidden from response)
    const deptCreate = await sa.agent
      .post('/api/super-admin/departments')
      .set('X-CSRF-Token', sa.csrf)
      .send({ departmentName: 'Electronics', name: 'B.Sc. Electronics', stream: 'unaided' });
    expect(deptCreate.status).toBe(201);
    const eceId = deptCreate.body.department.id as number;
    expect(deptCreate.body.department.code).toBeUndefined();
    expect(deptCreate.body.department.departmentName).toBe('Electronics');
    expect(deptCreate.body.department.stream).toBe('unaided');

    // Same course name in a different stream (aided vs unaided) is allowed -> 201
    expect(
      (
        await sa.agent
          .post('/api/super-admin/departments')
          .set('X-CSRF-Token', sa.csrf)
          .send({ departmentName: 'Other Dept', name: 'B.Sc. Electronics', stream: 'aided' })
      ).status,
    ).toBe(201);

    // Duplicate (course name, stream) regardless of department name -> 409
    expect(
      (
        await sa.agent
          .post('/api/super-admin/departments')
          .set('X-CSRF-Token', sa.csrf)
          .send({ departmentName: 'Other Dept', name: 'b.sc. electronics', stream: 'unaided' })
      ).status,
    ).toBe(409);

    // Create coordinator for ECE -> succeeds & queues activation email in background outbox
    const coordCreate = await sa.agent
      .post('/api/super-admin/staff')
      .set('X-CSRF-Token', sa.csrf)
      .send({ name: 'ECE Coord', email: 'coord.ece@fake.edu', role: 'coordinator', departmentId: eceId });
    expect(coordCreate.status).toBe(201);
    const eceCoordId = coordCreate.body.staff.id as string;

    // Not sent synchronously inside the HTTP request; delivered by the background worker
    expect(w.mailer.getOutbox!()).toHaveLength(0);
    const worker = new NotificationWorker({ db: w.db, mailer: w.mailer, batchSize: 10 });
    await worker.runOnce();
    expect(w.mailer.getOutbox!()).toHaveLength(1);
    expect(w.mailer.getOutbox!()[0]!.to).toBe('coord.ece@fake.edu');

    // Second active coordinator for ECE -> 409
    expect(
      (
        await sa.agent
          .post('/api/super-admin/staff')
          .set('X-CSRF-Token', sa.csrf)
          .send({ name: 'ECE Coord 2', email: 'coord2.ece@fake.edu', role: 'coordinator', departmentId: eceId })
      ).status,
    ).toBe(409);

    // Resend activation works while active & unactivated (queued through worker)
    expect(
      (
        await sa.agent
          .post(`/api/super-admin/staff/${eceCoordId}/resend-activation`)
          .set('X-CSRF-Token', sa.csrf)
      ).status,
    ).toBe(200);
    expect(w.mailer.getOutbox!()).toHaveLength(1);
    await worker.runOnce();
    expect(w.mailer.getOutbox!()).toHaveLength(2);

    // Secret links are scrubbed from email_outbox after sending and never put in notifications
    const outboxBodies = await w.db.query<{ body_text: string; email_status: string }>(
      'SELECT body_text, email_status::text AS email_status FROM email_outbox',
    );
    expect(outboxBodies.rows.every((r) => r.email_status === 'sent' && r.body_text === '')).toBe(true);
    const inAppCount = Number(
      (await w.db.query<{ count: string }>('SELECT count(*)::text AS count FROM notifications')).rows[0]!.count,
    );
    expect(inAppCount).toBe(0);

    // Cannot delete an active staff account
    expect(
      (
        await sa.agent
          .delete(`/api/super-admin/staff/${w.officerId}`)
          .set('X-CSRF-Token', sa.csrf)
      ).status,
    ).toBe(400);

    // Add a second active officer so deactivating officer@fake.edu does not trip the last-active-officer guard
    const secondOfficer = await sa.agent
      .post('/api/super-admin/staff')
      .set('X-CSRF-Token', sa.csrf)
      .send({ name: 'Officer Backup', email: 'officer.backup@fake.edu', role: 'admin' });
    expect(secondOfficer.status).toBe(201);

    // Deactivating an active officer immediately revokes their session
    const deactivate = await sa.agent
      .patch(`/api/super-admin/staff/${w.officerId}`)
      .set('X-CSRF-Token', sa.csrf)
      .send({ isActive: false });
    expect(deactivate.status).toBe(200);
    expect((await off.agent.get('/api/officer/drives')).status).toBe(401);

    // Deleting a deactivated staff account removes from list, frees email, preserves audit log & user ID
    const delRes = await sa.agent
      .delete(`/api/super-admin/staff/${w.officerId}`)
      .set('X-CSRF-Token', sa.csrf);
    expect(delRes.status).toBe(200);

    const staffAfterDel = await sa.agent.get('/api/super-admin/staff?page=1&limit=50');
    expect(staffAfterDel.body.items.some((s: { id: string }) => s.id === w.officerId)).toBe(false);

    // Freed email can immediately be reused for a brand-new account
    const reuseEmail = await sa.agent
      .post('/api/super-admin/staff')
      .set('X-CSRF-Token', sa.csrf)
      .send({ name: 'New Officer', email: 'officer@fake.edu', role: 'admin' });
    expect(reuseEmail.status).toBe(201);

    // Past user row still exists (keeps all FK references & activity logs intact)
    const tombstoneCheck = await w.db.query<{ deleted_at: string | null }>(
      'SELECT deleted_at::text AS deleted_at FROM users WHERE id = $1',
      [w.officerId],
    );
    expect(tombstoneCheck.rows[0]!.deleted_at).not.toBeNull();

    // Audit log records changes & supports pagination
    const logs = await sa.agent.get('/api/super-admin/audit-logs?page=1&limit=5');
    expect(logs.status).toBe(200);
    expect(logs.body.items.some((l: { action: string }) => l.action === 'staff.deleted')).toBe(true);
    expect(logs.body.pagination.total).toBeGreaterThanOrEqual(4);
  });
});

describe('Officer API, drives lifecycle, rounds, and Student CSV import', () => {
  it('manages companies, drives, rounds (single highest final), and enforces role boundaries', async () => {
    const w = await setupWorld();
    const sa = await w.login('sa@fake.edu');
    const off = await w.login('officer@fake.edu');
    const coord = await w.login('coord.cse@fake.edu');
    const stu = await w.login('ananya@fake.edu');

    // Officer and Super Admin can use /api/officer/*; Staff Coordinator and Student refused
    expect((await sa.agent.get('/api/officer/companies')).status).toBe(200);
    expect((await sa.agent.get('/api/officer/drives')).status).toBe(200);
    for (const s of [coord, stu]) {
      expect((await s.agent.get('/api/officer/companies')).status).toBe(403);
      expect((await s.agent.get('/api/officer/drives')).status).toBe(403);
    }

    // Company rejects http:// website
    expect(
      (
        await off.agent
          .post('/api/officer/companies')
          .set('X-CSRF-Token', off.csrf)
          .send({ name: 'Bad URL Co', website: 'http://example.com' })
      ).status,
    ).toBe(400);

    const compRes = await off.agent
      .post('/api/officer/companies')
      .set('X-CSRF-Token', off.csrf)
      .send({ name: 'Zenith Fake', website: 'https://zenith.example' });
    expect(compRes.status).toBe(201);
    const companyId = compRes.body.company.id as string;

    const futureDeadline = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
    const driveRes = await off.agent
      .post('/api/officer/drives')
      .set('X-CSRF-Token', off.csrf)
      .send({
        companyId,
        title: 'Backend Engineer',
        description: 'Backend API development role.',
        noLinkProvided: true,
        location: 'Bengaluru',
        packageDetails: '9 LPA',
        driveDate: '2027-02-15',
        deadline: futureDeadline,
        maxArrears: 0,
        departmentIds: [],
        batchYears: [],
        rounds: [
          { roundNo: 1, name: 'Online Test', isFinal: false },
          { roundNo: 2, name: 'Final Interview', isFinal: true },
        ],
      });
    expect(driveRes.status).toBe(201);
    const driveId = driveRes.body.drive.id as string;

    // Cannot publish without dept and batch
    expect(
      (
        await off.agent
          .post(`/api/officer/drives/${driveId}/status`)
          .set('X-CSRF-Token', off.csrf)
          .send({ status: 'published' })
      ).status,
    ).toBe(400);

    // Assign dept & batch, then publish
    expect(
      (
        await off.agent
          .patch(`/api/officer/drives/${driveId}`)
          .set('X-CSRF-Token', off.csrf)
          .send({ departmentIds: [w.cseId, w.itId], batchYears: [2026] })
      ).status,
    ).toBe(200);
    expect(
      (
        await off.agent
          .post(`/api/officer/drives/${driveId}/status`)
          .set('X-CSRF-Token', off.csrf)
          .send({ status: 'published' })
      ).status,
    ).toBe(200);

    // Reject non-highest final round
    expect(
      (
        await off.agent
          .put(`/api/officer/drives/${driveId}/rounds`)
          .set('X-CSRF-Token', off.csrf)
          .send({
            rounds: [
              { roundNo: 1, name: 'Test', isFinal: true },
              { roundNo: 2, name: 'HR', isFinal: false },
            ],
          })
      ).status,
    ).toBe(400);

    // Move final round from round 2 to round 3 atomically
    const moved = await off.agent
      .put(`/api/officer/drives/${driveId}/rounds`)
      .set('X-CSRF-Token', off.csrf)
      .send({
        rounds: [
          { roundNo: 1, name: 'Test', isFinal: false },
          { roundNo: 2, name: 'Tech', isFinal: false },
          { roundNo: 3, name: 'HR Final', isFinal: true },
        ],
      });
    expect(moved.status).toBe(200);
    expect(moved.body.rounds[2].isFinal).toBe(true);
  });

  it('previews CSV errors without saving, blocks staff collisions, enforces all-or-nothing, and imports valid CSV', async () => {
    const w = await setupWorld({ maxCsvRows: 3, maxCsvBytes: 2048 });
    const off = await w.login('officer@fake.edu');

    // Invalid CSV: duplicate reg no, duplicate email, existing staff email, unknown dept
    const badCsv = Buffer.from(
      [
        'name,email,register_no,course_name,stream,batch_year,cgpa,arrears',
        'Staff Collision,officer@fake.edu,2026CSE901,Computer Science,unaided,2026,8.0,0',
        'Dup One,dup@fake.edu,2026CSE902,Unknown Course,unaided,2026,11.0,0',
        'Dup Two,dup@fake.edu,2026CSE902,Computer Science,unaided,2026,8.0,0',
      ].join('\n'),
      'utf8',
    );

    const preview = await off.agent
      .post('/api/officer/students/import/preview')
      .set('X-CSRF-Token', off.csrf)
      .attach('file', badCsv, { filename: 'students.csv', contentType: 'text/csv' });
    expect(preview.status).toBe(200);
    expect(preview.body.canConfirm).toBe(false);
    expect(preview.body.errors.length).toBeGreaterThanOrEqual(4);
    expect(
      preview.body.errors.some((e: { message: string }) => /staff account/i.test(e.message)),
    ).toBe(true);

    // Confirm on bad CSV aborts all-or-nothing (zero rows inserted, staff untouched)
    const confirmBad = await off.agent
      .post('/api/officer/students/import/confirm')
      .set('X-CSRF-Token', off.csrf)
      .attach('file', badCsv, { filename: 'students.csv', contentType: 'text/csv' });
    expect(confirmBad.status).toBe(400);
    const staffCheck = await w.db.query<{ role: string }>(
      "SELECT role::text AS role FROM users WHERE lower(email) = 'officer@fake.edu'",
    );
    expect(staffCheck.rows[0]!.role).toBe('admin');

    // Exceed max row limit -> 400
    const tooManyRows = Buffer.from(
      [
        'name,email,register_no,course_name,stream,batch_year,cgpa,arrears',
        'S1,s1@fake.edu,2026CSE801,Computer Science,unaided,2026,8.0,0',
        'S2,s2@fake.edu,2026CSE802,Computer Science,unaided,2026,8.0,0',
        'S3,s3@fake.edu,2026CSE803,Computer Science,unaided,2026,8.0,0',
        'S4,s4@fake.edu,2026CSE804,Computer Science,unaided,2026,8.0,0',
      ].join('\n'),
      'utf8',
    );
    expect(
      (
        await off.agent
          .post('/api/officer/students/import/preview')
          .set('X-CSRF-Token', off.csrf)
          .attach('file', tooManyRows, { filename: 'many.csv', contentType: 'text/csv' })
      ).status,
    ).toBe(400);

    // Valid CSV: preview writes nothing, confirm saves all & sends activation links
    const goodCsv = Buffer.from(
      [
        'name,email,register_no,course_name,stream,batch_year,cgpa,arrears',
        'New One,new1@fake.edu,2026CSE701,Computer Science,unaided,2026,8.4,0',
        'New Two,new2@fake.edu,2026IT701,Information Technology,unaided,2026,7.9,1',
      ].join('\n'),
      'utf8',
    );
    const goodPreview = await off.agent
      .post('/api/officer/students/import/preview')
      .set('X-CSRF-Token', off.csrf)
      .attach('file', goodCsv, { filename: 'good.csv', contentType: 'text/csv' });
    expect(goodPreview.status).toBe(200);
    expect(goodPreview.body.canConfirm).toBe(true);
    expect(goodPreview.body.validCount).toBe(2);

    const beforeConfirm = await w.db.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM student_profiles WHERE register_no IN ('2026CSE701', '2026IT701')",
    );
    expect(Number(beforeConfirm.rows[0]!.count)).toBe(0);

    const goodConfirm = await off.agent
      .post('/api/officer/students/import/confirm')
      .set('X-CSRF-Token', off.csrf)
      .attach('file', goodCsv, { filename: 'good.csv', contentType: 'text/csv' });
    expect(goodConfirm.status).toBe(201);
    expect(goodConfirm.body.importedCount).toBe(2);
    expect(w.mailer.getOutbox!()).toHaveLength(2);

    // Reject oversized CSV and disguised binary
    expect(
      (
        await off.agent
          .post('/api/officer/students/import/preview')
          .set('X-CSRF-Token', off.csrf)
          .attach('file', Buffer.alloc(4096, 'a'), { filename: 'big.csv', contentType: 'text/csv' })
      ).status,
    ).toBe(413);
    expect(
      (
        await off.agent
          .post('/api/officer/students/import/preview')
          .set('X-CSRF-Token', off.csrf)
          .attach('file', FAKE_PDF, { filename: 'fake.csv', contentType: 'text/csv' })
      ).status,
    ).toBe(400);
  });

  it('previews web/public/sample_students.csv and imports 300 fake students on placement_portal_test', async () => {
    const w = await setupWorld({ maxCsvBytes: 5 * 1024 * 1024, maxCsvRows: 2000 });
    const off = await w.login('officer@fake.edu');

    // Seed all 25 UG courses (8 aided, 17 unaided) into placement_portal_test
    for (const dept of FAKE_DEPARTMENTS) {
      await w.db.query(
        `INSERT INTO departments (code, name, stream)
         VALUES ($1, $2, $3::department_stream)
         ON CONFLICT (code) DO NOTHING`,
        [dept.code, dept.name, dept.stream],
      );
    }

    // 1. Validate the downloadable sample CSV file itself against all 25 courses (includes blank CGPA)
    const sampleCsvPath = resolve(process.cwd(), '..', 'web', 'public', 'sample_students.csv');
    const sampleCsv = await readFile(sampleCsvPath);
    const samplePreview = await off.agent
      .post('/api/officer/students/import/preview')
      .set('X-CSRF-Token', off.csrf)
      .attach('file', sampleCsv, { filename: 'sample_students.csv', contentType: 'text/csv' });
    expect(samplePreview.status).toBe(200);
    expect(samplePreview.body.canConfirm).toBe(true);
    expect(samplePreview.body.errorCount).toBe(0);
    expect(samplePreview.body.validCount).toBe(4);
    expect(
      samplePreview.body.validRows.some((r: { cgpa: number | null }) => r.cgpa === null),
    ).toBe(true);

    // 1b. Also accept CSV with the cgpa column completely omitted
    const noCgpaCsv = Buffer.from(
      [
        'name,email,register_no,course_name,stream,batch_year,arrears',
        'No CGPA Student,nocgpa@student-fake.edu,2027NOCGPA1,B.Sc. Computer Science,unaided,2027,0',
      ].join('\n'),
      'utf8',
    );
    const noCgpaPreview = await off.agent
      .post('/api/officer/students/import/preview')
      .set('X-CSRF-Token', off.csrf)
      .attach('file', noCgpaCsv, { filename: 'no_cgpa.csv', contentType: 'text/csv' });
    expect(noCgpaPreview.status).toBe(200);
    expect(noCgpaPreview.body.errors).toEqual([]);
    expect(noCgpaPreview.body.canConfirm).toBe(true);
    expect(noCgpaPreview.body.validRows[0].cgpa).toBeNull();

    // 2. Generate 300 fake students across all 25 UG courses (including both CS streams)
    const lines = ['name,email,register_no,course_name,stream,batch_year,cgpa,arrears'];
    for (let i = 1; i <= 300; i += 1) {
      const dept = FAKE_DEPARTMENTS[(i - 1) % FAKE_DEPARTMENTS.length]!;
      const cleanCourseName = dept.name.replace(/\s*\((Aided|Unaided)\)\s*$/i, '').trim();
      const num = String(i).padStart(3, '0');
      const cgpa = (6 + (i % 40) * 0.1).toFixed(2);
      const arrears = i % 7 === 0 ? 1 : 0;
      lines.push(
        `Fake Student ${num},bulk300_${num}@student-fake.edu,2027BULK${num},${cleanCourseName},${dept.stream},2027,${cgpa},${arrears}`,
      );
    }
    const bulkCsv = Buffer.from(lines.join('\n'), 'utf8');

    const preview = await off.agent
      .post('/api/officer/students/import/preview')
      .set('X-CSRF-Token', off.csrf)
      .attach('file', bulkCsv, { filename: 'students_300.csv', contentType: 'text/csv' });
    expect(preview.status).toBe(200);
    expect(preview.body.totalRows).toBe(300);
    expect(preview.body.validCount).toBe(300);
    expect(preview.body.errorCount).toBe(0);
    expect(preview.body.canConfirm).toBe(true);

    // Preview must not save anything
    const beforeCount = await w.db.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM student_profiles WHERE register_no LIKE '2027BULK%'",
    );
    expect(Number(beforeCount.rows[0]!.count)).toBe(0);

    // Confirm imports all 300 atomically
    const confirm = await off.agent
      .post('/api/officer/students/import/confirm')
      .set('X-CSRF-Token', off.csrf)
      .attach('file', bulkCsv, { filename: 'students_300.csv', contentType: 'text/csv' });
    expect(confirm.status).toBe(201);
    expect(confirm.body.importedCount).toBe(300);

    const [profileRes, userRes, tokenRes, outboxRes, auditRes] = await Promise.all([
      w.db.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM student_profiles WHERE register_no LIKE '2027BULK%'",
      ),
      w.db.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM users WHERE email LIKE 'bulk300_%@student-fake.edu' AND role = 'student' AND activated_at IS NULL AND is_active = TRUE",
      ),
      w.db.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM auth_tokens t
         JOIN users u ON u.id = t.user_id
         WHERE u.email LIKE 'bulk300_%@student-fake.edu'
           AND t.purpose = 'account_activation'
           AND t.used_at IS NULL`,
      ),
      w.db.query<{ count: string }>('SELECT count(*)::text AS count FROM email_outbox'),
      w.db.query<{ details: { importedCount: number } }>(
        "SELECT details FROM audit_log WHERE action = 'students.csv_imported' ORDER BY id DESC LIMIT 1",
      ),
    ]);

    expect(Number(profileRes.rows[0]!.count)).toBe(300);
    expect(Number(userRes.rows[0]!.count)).toBe(300);
    expect(Number(tokenRes.rows[0]!.count)).toBe(300);
    expect(auditRes.rows[0]!.details.importedCount).toBe(300);

    // Currently CSV activation emails are sent synchronously inside the HTTP request,
    // NOT queued in email_outbox for background worker retries.
    expect(w.mailer.getOutbox!()).toHaveLength(300);
    expect(Number(outboxRes.rows[0]!.count)).toBe(0);
  });
});

describe('Coordinator isolation, Student rules, and private File Storage', () => {
  it('enforces student read-only academic fields, open/applied drives, withdraw & re-register, and coordinator isolation', async () => {
    const w = await setupWorld();
    const off = await w.login('officer@fake.edu');
    const coordCse = await w.login('coord.cse@fake.edu');
    const coordIt = await w.login('coord.it@fake.edu');
    const stuCse1 = await w.login('ananya@fake.edu'); // 8.8, 0 arrears (eligible)
    const stuCse2 = await w.login('rohan@fake.edu');  // 6.2, 1 arrear (ineligible)

    // Student cannot edit arrears, batch, or department directly
    for (const payload of [
      { arrears: 0 },
      { batchYear: 2027 },
      { departmentId: w.itId },
    ]) {
      const bad = await stuCse2.agent
        .patch('/api/student/profile')
        .set('X-CSRF-Token', stuCse2.csrf)
        .send(payload);
      expect(bad.status).toBe(400);
    }

    // Student CAN edit CGPA directly (set value and clear to null) without approval
    const setCgpa = await stuCse2.agent
      .patch('/api/student/profile')
      .set('X-CSRF-Token', stuCse2.csrf)
      .send({ cgpa: 7.55 });
    expect(setCgpa.status).toBe(200);
    expect(setCgpa.body.profile.cgpa).toBe(7.55);

    const clearCgpa = await stuCse2.agent
      .patch('/api/student/profile')
      .set('X-CSRF-Token', stuCse2.csrf)
      .send({ cgpa: null });
    expect(clearCgpa.status).toBe(200);
    expect(clearCgpa.body.profile.cgpa).toBeNull();

    // Create shared CSE+IT drive and an IT-only drive
    const compId = (
      await off.agent
        .post('/api/officer/companies')
        .set('X-CSRF-Token', off.csrf)
        .send({ name: 'Alpha Fake' })
    ).body.company.id as string;

    const soonDeadline = new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString();
    const laterDeadline = new Date(Date.now() + 10 * 24 * 3600 * 1000).toISOString();

    const sharedDriveId = (
      await off.agent
        .post('/api/officer/drives')
        .set('X-CSRF-Token', off.csrf)
        .send({
          companyId: compId,
          title: 'Shared Drive',
          description: 'Shared campus drive.',
          noLinkProvided: true,
          driveDate: '2027-02-20',
          deadline: laterDeadline,
          maxArrears: 0,
          departmentIds: [w.cseId, w.itId],
          batchYears: [2026],
          rounds: [{ roundNo: 1, name: 'Test', isFinal: true }],
        })
    ).body.drive.id as string;

    const itOnlyDriveId = (
      await off.agent
        .post('/api/officer/drives')
        .set('X-CSRF-Token', off.csrf)
        .send({
          companyId: compId,
          title: 'IT Only Drive',
          description: 'IT department campus drive.',
          noLinkProvided: true,
          driveDate: '2027-02-18',
          deadline: soonDeadline,
          maxArrears: 0,
          departmentIds: [w.itId],
          batchYears: [2026],
          rounds: [{ roundNo: 1, name: 'Test', isFinal: true }],
        })
    ).body.drive.id as string;

    for (const id of [sharedDriveId, itOnlyDriveId]) {
      await off.agent
        .post(`/api/officer/drives/${id}/status`)
        .set('X-CSRF-Token', off.csrf)
        .send({ status: 'published' });
    }

    // Eligible student sees shared drive (not IT-only drive); ineligible student sees none
    const openCse1 = await stuCse1.agent.get('/api/student/drives/open');
    expect(openCse1.body.items.map((d: { id: string }) => d.id)).toEqual([sharedDriveId]);
    const openCse2 = await stuCse2.agent.get('/api/student/drives/open');
    expect(openCse2.body.items).toEqual([]);

    // Student cannot view IT-only drive detail
    expect((await stuCse1.agent.get(`/api/student/drives/${itOnlyDriveId}`)).status).toBe(403);

    // Ineligible student cannot register
    expect(
      (
        await stuCse2.agent
          .post(`/api/student/drives/${sharedDriveId}/register`)
          .set('X-CSRF-Token', stuCse2.csrf)
      ).status,
    ).toBe(403);

    // Eligible student registers, duplicate fails, withdraws, re-registers same row
    const reg1 = await stuCse1.agent
      .post(`/api/student/drives/${sharedDriveId}/register`)
      .set('X-CSRF-Token', stuCse1.csrf);
    expect(reg1.status).toBe(201);
    const appId = reg1.body.application.id as string;

    expect(
      (
        await stuCse1.agent
          .post(`/api/student/drives/${sharedDriveId}/register`)
          .set('X-CSRF-Token', stuCse1.csrf)
      ).status,
    ).toBe(409);

    expect(
      (
        await stuCse1.agent
          .post(`/api/student/drives/${sharedDriveId}/withdraw`)
          .set('X-CSRF-Token', stuCse1.csrf)
      ).status,
    ).toBe(200);

    const rereg = await stuCse1.agent
      .post(`/api/student/drives/${sharedDriveId}/register`)
      .set('X-CSRF-Token', stuCse1.csrf);
    expect(rereg.status).toBe(200);
    expect(rereg.body.application.id).toBe(appId);
    expect(rereg.body.application.reregistered).toBe(true);

    // While drive is still published, IT coordinator sees eligible-but-not-registered IT student ONLY
    const itNotReg = await coordIt.agent.get(`/api/coordinator/drives/${sharedDriveId}/eligible-not-registered`);
    expect(itNotReg.status).toBe(200);
    expect(itNotReg.body.items.map((r: { registerNo: string }) => r.registerNo)).toEqual(['2026IT001']);

    // Close the drive -> student STILL sees it under /applications!
    await off.agent
      .post(`/api/officer/drives/${sharedDriveId}/status`)
      .set('X-CSRF-Token', off.csrf)
      .send({ status: 'closed' });
    const myApps = await stuCse1.agent.get('/api/student/applications');
    expect(myApps.body.items.map((a: { driveId: string }) => a.driveId)).toEqual([sharedDriveId]);
    expect(myApps.body.items[0].driveStatus).toBe('closed');
    // And cannot withdraw after closed
    expect(
      (
        await stuCse1.agent
          .post(`/api/student/drives/${sharedDriveId}/withdraw`)
          .set('X-CSRF-Token', stuCse1.csrf)
      ).status,
    ).toBe(400);

    // Coordinator isolation:
    // CSE coordinator sees ONLY CSE students on shared drive, refused on IT-only drive & IT student
    const cseRegs = await coordCse.agent.get(`/api/coordinator/drives/${sharedDriveId}/registrations`);
    expect(cseRegs.status).toBe(200);
    expect(cseRegs.body.items.map((r: { registerNo: string }) => r.registerNo)).toEqual(['2026CSE001']);

    // After drive closes, eligible_drives excludes closed drives so follow-up list is empty
    const itNotRegClosed = await coordIt.agent.get(`/api/coordinator/drives/${sharedDriveId}/eligible-not-registered`);
    expect(itNotRegClosed.status).toBe(200);
    expect(itNotRegClosed.body.items).toEqual([]);

    expect((await coordCse.agent.get(`/api/coordinator/drives/${itOnlyDriveId}/registrations`)).status).toBe(403);
    expect((await coordCse.agent.get(`/api/coordinator/students/${w.stuIt1Id}`)).status).toBe(403);

    // Own-dept student detail omits resumeFileId
    const ownStu = await coordCse.agent.get(`/api/coordinator/students/${w.stuCse1Id}`);
    expect(ownStu.status).toBe(200);
    expect(ownStu.body.student.resumeFileId).toBeUndefined();

    // Record a selection for stuCse1 on sharedDriveId and create a not-activated CSE student
    await w.db.query(
      "UPDATE applications SET status = 'selected' WHERE drive_id = $1 AND student_id = $2",
      [sharedDriveId, w.stuCse1Id],
    );
    const notActivatedId = (
      await w.db.query<{ id: string }>(
        `INSERT INTO users (name, email, password_hash, role, department_id, must_change_password, is_active, activated_at)
         VALUES ('Pending CSE', 'pending.cse@fake.edu', 'hash', 'student', $1, TRUE, TRUE, NULL)
         RETURNING id::text AS id`,
        [w.cseId],
      )
    ).rows[0]!.id;
    await w.db.query(
      `INSERT INTO student_profiles (user_id, register_no, batch_year, cgpa, arrears)
       VALUES ($1, '2026CSE003', 2026, 7.5, 0)`,
      [notActivatedId],
    );
    // Reset stuCse2's last_login_at and verify a failed login does NOT set last_login_at
    await w.db.query('UPDATE users SET last_login_at = NULL WHERE id = $1', [w.stuCse2Id]);
    await request(w.app)
      .post('/api/auth/login')
      .send({ email: 'rohan@fake.edu', password: 'WrongPassword!12', turnstileToken: 'ok' });
    const stu2LoginCheck = await w.db.query<{ last_login_at: string | null }>(
      'SELECT last_login_at::text AS last_login_at FROM users WHERE id = $1',
      [w.stuCse2Id],
    );
    expect(stu2LoginCheck.rows[0]!.last_login_at).toBeNull();

    // GET /api/coordinator/students: ignores departmentId override, enforces own course strictly
    const cseList = await coordCse.agent.get(`/api/coordinator/students?departmentId=${w.itId}`);
    expect(cseList.status).toBe(200);
    expect(cseList.body.items.map((s: { registerNo: string }) => s.registerNo)).toEqual([
      '2026CSE001',
      '2026CSE002',
      '2026CSE003',
    ]);
    const row1 = cseList.body.items[0];
    expect(row1.lastLoginAt).not.toBeNull();
    expect(row1.registeredDrivesCount).toBe(1);
    expect(row1.selectedCount).toBe(1);
    expect(row1.selectedDrives).toEqual([
      { driveId: sharedDriveId, companyName: 'Alpha Fake', title: 'Shared Drive' },
    ]);
    expect(row1.resumeFileId).toBeUndefined();

    const row2 = cseList.body.items[1];
    expect(row2.activatedAt).not.toBeNull();
    expect(row2.lastLoginAt).toBeNull();
    expect(row2.registeredDrivesCount).toBe(0);
    expect(row2.selectedCount).toBe(0);

    const row3 = cseList.body.items[2];
    expect(row3.activatedAt).toBeNull();
    expect(row3.lastLoginAt).toBeNull();

    // IT coordinator cannot see ANY CSE student in /students
    const itList = await coordIt.agent.get(`/api/coordinator/students?departmentId=${w.cseId}`);
    expect(itList.status).toBe(200);
    expect(itList.body.items.map((s: { registerNo: string }) => s.registerNo)).toEqual(['2026IT001']);

    // Filter: never_signed_in
    const neverSignedIn = await coordCse.agent.get('/api/coordinator/students?filter=never_signed_in');
    expect(neverSignedIn.body.items.map((s: { registerNo: string }) => s.registerNo)).toEqual([
      '2026CSE002',
      '2026CSE003',
    ]);

    // Filter: not_registered
    const notRegistered = await coordCse.agent.get('/api/coordinator/students?filter=not_registered');
    expect(notRegistered.body.items.map((s: { registerNo: string }) => s.registerNo)).toEqual([
      '2026CSE002',
      '2026CSE003',
    ]);

    // Search by register number or name
    const searched = await coordCse.agent.get('/api/coordinator/students?q=2026CSE001');
    expect(searched.body.items.map((s: { registerNo: string }) => s.registerNo)).toEqual(['2026CSE001']);

    // Coordinator write attempt refused
    expect(
      (
        await coordCse.agent
          .post('/api/coordinator/anything')
          .set('X-CSRF-Token', coordCse.csrf)
      ).status,
    ).toBe(403);
  });

  it('validates file magic bytes/sizes, blocks path traversal, and enforces download permissions', async () => {
    const w = await setupWorld({ maxResumeBytes: 1024 });
    const sa = await w.login('sa@fake.edu');
    const off = await w.login('officer@fake.edu');
    const coordCse = await w.login('coord.cse@fake.edu');
    const coordIt = await w.login('coord.it@fake.edu');
    const stuCse1 = await w.login('ananya@fake.edu');
    const stuCse2 = await w.login('rohan@fake.edu');

    // Storage module blocks path traversal & non-UUID keys
    await expect(w.storage.put('../escape', Buffer.from('x'))).rejects.toThrow();
    await expect(w.storage.getStream('foo/bar')).rejects.toThrow();
    await expect(w.storage.delete('resume.pdf')).rejects.toThrow();

    // Fake PDF (PNG bytes renamed .pdf) rejected
    expect(
      (
        await stuCse1.agent
          .post('/api/student/profile/resume')
          .set('X-CSRF-Token', stuCse1.csrf)
          .attach('file', FAKE_PNG, { filename: 'fake.pdf', contentType: 'application/pdf' })
      ).status,
    ).toBe(400);

    // Oversized PDF rejected (413)
    expect(
      (
        await stuCse1.agent
          .post('/api/student/profile/resume')
          .set('X-CSRF-Token', stuCse1.csrf)
          .attach('file', Buffer.concat([FAKE_PDF, Buffer.alloc(2048)]), {
            filename: 'big.pdf',
            contentType: 'application/pdf',
          })
      ).status,
    ).toBe(413);

    // Valid PDF upload succeeds
    const uploadRes = await stuCse1.agent
      .post('/api/student/profile/resume')
      .set('X-CSRF-Token', stuCse1.csrf)
      .attach('file', FAKE_PDF, { filename: '../my_resume.pdf', contentType: 'application/pdf' });
    expect(uploadRes.status).toBe(200);
    const resumeFileId = uploadRes.body.resume.fileId as string;

    // Resume visibility: owner student, officer & super_admin ALLOWED; other student & coordinator REFUSED
    const ownerDl = await stuCse1.agent.get(`/api/files/${resumeFileId}`);
    expect(ownerDl.status).toBe(200);
    expect(ownerDl.headers['x-content-type-options']).toBe('nosniff');
    expect(ownerDl.headers['content-disposition']).toContain('my_resume.pdf');

    expect((await off.agent.get(`/api/files/${resumeFileId}`)).status).toBe(200);
    expect((await stuCse2.agent.get(`/api/files/${resumeFileId}`)).status).toBe(403);
    expect((await coordCse.agent.get(`/api/files/${resumeFileId}`)).status).toBe(403);
    expect((await sa.agent.get(`/api/files/${resumeFileId}`)).status).toBe(200);
    expect((await request(w.app).get(`/api/files/${resumeFileId}`)).status).toBe(401);

    // Drive attachment visibility: officer, targeted-dept coordinator, eligible student ALLOWED; others REFUSED
    const compId = (
      await off.agent
        .post('/api/officer/companies')
        .set('X-CSRF-Token', off.csrf)
        .send({ name: 'Attach Co' })
    ).body.company.id as string;

    const cseDriveId = (
      await off.agent
        .post('/api/officer/drives')
        .set('X-CSRF-Token', off.csrf)
        .send({
          companyId: compId,
          title: 'CSE Drive',
          description: 'CSE campus drive.',
          noLinkProvided: true,
          driveDate: '2027-03-01',
          deadline: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
          maxArrears: 0,
          departmentIds: [w.cseId],
          batchYears: [2026],
        })
    ).body.drive.id as string;

    await off.agent
      .post(`/api/officer/drives/${cseDriveId}/status`)
      .set('X-CSRF-Token', off.csrf)
      .send({ status: 'published' });

    const attRes = await off.agent
      .post(`/api/officer/drives/${cseDriveId}/attachments`)
      .set('X-CSRF-Token', off.csrf)
      .attach('file', FAKE_PDF, { filename: 'jd.pdf', contentType: 'application/pdf' });
    expect(attRes.status).toBe(201);
    const attFileId = attRes.body.attachment.fileId as string;

    expect((await off.agent.get(`/api/files/${attFileId}`)).status).toBe(200);
    expect((await coordCse.agent.get(`/api/files/${attFileId}`)).status).toBe(200);
    expect((await coordIt.agent.get(`/api/files/${attFileId}`)).status).toBe(403);
    expect((await stuCse1.agent.get(`/api/files/${attFileId}`)).status).toBe(200);
    expect((await stuCse2.agent.get(`/api/files/${attFileId}`)).status).toBe(403);
    expect((await sa.agent.get(`/api/files/${attFileId}`)).status).toBe(200);
  });
});

describe('Profile change requests, email confirmation, and inline PDF resume link', () => {
  it('enforces approval permissions, keeps old values until approval, refuses duplicates, and confirms email via new-address link', async () => {
    const w = await setupWorld();
    const sa = await w.login('sa@fake.edu');
    const off = await w.login('officer@fake.edu');
    const coordCse = await w.login('coord.cse@fake.edu');
    const coordIt = await w.login('coord.it@fake.edu');
    const stuCse1 = await w.login('ananya@fake.edu');

    // Duplicate register number refused on request
    const dupRegRes = await stuCse1.agent
      .post('/api/student/profile/change-requests')
      .set('X-CSRF-Token', stuCse1.csrf)
      .send({ requestedRegisterNo: '2026CSE002' });
    expect(dupRegRes.status).toBe(409);

    // CGPA is no longer submitted through coordinator change requests
    expect(
      (
        await stuCse1.agent
          .post('/api/student/profile/change-requests')
          .set('X-CSRF-Token', stuCse1.csrf)
          .send({ requestedCgpa: 9.25 })
      ).status,
    ).toBe(400);

    // Valid request for register number, course, and batch year
    const createReq = await stuCse1.agent
      .post('/api/student/profile/change-requests')
      .set('X-CSRF-Token', stuCse1.csrf)
      .send({
        requestedRegisterNo: '2026CSE999',
        requestedDepartmentId: w.itId,
        requestedBatchYear: 2027,
        reason: 'University correction memo',
      });
    expect(createReq.status).toBe(201);
    const requestId = createReq.body.request.id as string;

    // Duplicate pending request refused
    expect(
      (
        await stuCse1.agent
          .post('/api/student/profile/change-requests')
          .set('X-CSRF-Token', stuCse1.csrf)
          .send({ requestedBatchYear: 2028 })
      ).status,
    ).toBe(409);

    // Old values remain active before approval
    const beforeApprove = await stuCse1.agent.get('/api/student/profile');
    expect(beforeApprove.body.profile.registerNo).toBe('2026CSE001');
    expect(beforeApprove.body.profile.department.id).toBe(w.cseId);
    expect(beforeApprove.body.profile.batchYear).toBe(2026);
    expect(beforeApprove.body.profile.cgpa).toBe(8.8);

    // Permission checks: student CANNOT approve own change; officer, super admin, and IT coordinator CANNOT approve/reject
    for (const actor of [stuCse1, off, sa, coordIt]) {
      expect(
        (
          await actor.agent
            .post(`/api/coordinator/profile-change-requests/${requestId}/approve`)
            .set('X-CSRF-Token', actor.csrf)
            .send({})
        ).status,
      ).toBe(403);
      expect(
        (
          await actor.agent
            .post(`/api/coordinator/profile-change-requests/${requestId}/reject`)
            .set('X-CSRF-Token', actor.csrf)
            .send({})
        ).status,
      ).toBe(403);
    }

    // IT coordinator cannot see CSE student's request
    const itReqList = await coordIt.agent.get('/api/coordinator/profile-change-requests?status=pending');
    expect(itReqList.body.items).toEqual([]);

    // CSE Staff Coordinator sees and approves the request
    const cseReqList = await coordCse.agent.get('/api/coordinator/profile-change-requests?status=pending');
    expect(cseReqList.body.items).toHaveLength(1);
    const approveRes = await coordCse.agent
      .post(`/api/coordinator/profile-change-requests/${requestId}/approve`)
      .set('X-CSRF-Token', coordCse.csrf)
      .send({ note: 'Verified' });
    expect(approveRes.status).toBe(200);

    // New values now apply (CGPA remains unchanged unless student or Super Admin edits it directly)
    const afterApprove = await stuCse1.agent.get('/api/student/profile');
    expect(afterApprove.body.profile.registerNo).toBe('2026CSE999');
    expect(afterApprove.body.profile.department.id).toBe(w.itId);
    expect(afterApprove.body.profile.batchYear).toBe(2027);
    expect(afterApprove.body.profile.cgpa).toBe(8.8);

    // Re-approving already reviewed request -> 403 (student moved to IT) or 409
    expect(
      (
        await coordIt.agent
          .post(`/api/coordinator/profile-change-requests/${requestId}/approve`)
          .set('X-CSRF-Token', coordIt.csrf)
          .send({})
      ).status,
    ).toBe(403);

    // Email change: refuse email already in use
    const takenEmail = await stuCse1.agent
      .post('/api/student/profile/email-change-request')
      .set('X-CSRF-Token', stuCse1.csrf)
      .send({ newEmail: 'rohan@fake.edu' });
    expect(takenEmail.status).toBe(409);

    // Valid email change request sends confirmation link to NEW address via worker; old email stays active
    const emailReq = await stuCse1.agent
      .post('/api/student/profile/email-change-request')
      .set('X-CSRF-Token', stuCse1.csrf)
      .send({ newEmail: 'ananya.new@fake.edu' });
    expect(emailReq.status).toBe(200);
    expect((await stuCse1.agent.get('/api/student/profile')).body.profile.email).toBe('ananya@fake.edu');

    const worker = new NotificationWorker({ db: w.db, mailer: w.mailer, batchSize: 10 });
    await worker.runOnce();
    const sent = w.mailer.getOutbox!().find((m) => m.to === 'ananya.new@fake.edu');
    expect(sent).toBeDefined();
    const tokenMatch = /token=([A-Za-z0-9_-]+)/.exec(sent!.text);
    expect(tokenMatch).not.toBeNull();
    const rawToken = decodeURIComponent(tokenMatch![1]!);

    // Confirm email change updates email & token is single-use
    const confirmRes = await request(w.app)
      .post('/api/auth/confirm-email-change')
      .send({ token: rawToken });
    expect(confirmRes.status).toBe(200);
    expect((await stuCse1.agent.get('/api/student/profile')).body.profile.email).toBe('ananya.new@fake.edu');
    expect(
      (await request(w.app).post('/api/auth/confirm-email-change').send({ token: rawToken })).status,
    ).toBe(400);

    // Resume upload + inline open link (?inline=1) strictly checked
    const uploadRes = await stuCse1.agent
      .post('/api/student/profile/resume')
      .set('X-CSRF-Token', stuCse1.csrf)
      .attach('file', FAKE_PDF, { filename: 'cv.pdf', contentType: 'application/pdf' });
    expect(uploadRes.status).toBe(200);
    const resumeId = uploadRes.body.resume.fileId as string;

    const inlineOwn = await stuCse1.agent.get(`/api/files/${resumeId}?inline=1`);
    expect(inlineOwn.status).toBe(200);
    expect(inlineOwn.headers['content-disposition']).toMatch(/^inline;/);
    expect(inlineOwn.headers['x-content-type-options']).toBe('nosniff');
    expect((await off.agent.get(`/api/files/${resumeId}?inline=1`)).status).toBe(200);
    expect((await coordCse.agent.get(`/api/files/${resumeId}?inline=1`)).status).toBe(403);
    expect((await coordIt.agent.get(`/api/files/${resumeId}?inline=1`)).status).toBe(403);
  });
});

describe('Super Admin manages everything with safe soft-deletes and audit trail', () => {
  it('enforces self/last-admin guards, dept/company delete blockers, student direct edits with from/to audit, email reset flow, drive delete alerts, and soft-deleted round/result recalculation', async () => {
    const w = await setupWorld();
    const sa = await w.login('sa@fake.edu');
    const coord = await w.login('coord.cse@fake.edu');
    const stu = await w.login('ananya@fake.edu');

    // Super Admin cannot delete self or deactivate last active Super Admin
    const saId = (
      await w.db.query<{ id: string }>("SELECT id::text AS id FROM users WHERE email = 'sa@fake.edu'")
    ).rows[0]!.id;
    expect(
      (await sa.agent.delete(`/api/super-admin/staff/${saId}`).set('X-CSRF-Token', sa.csrf)).status,
    ).toBe(400);
    expect(
      (
        await sa.agent
          .patch(`/api/super-admin/staff/${saId}`)
          .set('X-CSRF-Token', sa.csrf)
          .send({ isActive: false })
      ).status,
    ).toBe(400);

    // Placement Officer can now manage departments & students; coordinators and students are refused
    expect(
      (await coord.agent.delete(`/api/super-admin/departments/${w.cseId}`).set('X-CSRF-Token', coord.csrf)).status,
    ).toBe(403);
    expect(
      (await stu.agent.delete(`/api/super-admin/students/${w.stuCse1Id}`).set('X-CSRF-Token', stu.csrf)).status,
    ).toBe(403);

    // Course uniqueness is (lower(course name), stream) regardless of department name
    const dNew = await sa.agent
      .post('/api/super-admin/departments')
      .set('X-CSRF-Token', sa.csrf)
      .send({ departmentName: 'Commerce', name: 'B.Com.', stream: 'unaided' });
    expect(dNew.status).toBe(201);
    const bcomId = dNew.body.department.id as number;
    expect(
      (
        await sa.agent
          .post('/api/super-admin/departments')
          .set('X-CSRF-Token', sa.csrf)
          .send({ departmentName: 'Different Dept', name: 'b.com. (Unaided)', stream: 'unaided' })
      ).status,
    ).toBe(409);

    // Department with active students/Staff Coordinators cannot be deleted -> 409
    expect(
      (await sa.agent.delete(`/api/super-admin/departments/${w.cseId}`).set('X-CSRF-Token', sa.csrf)).status,
    ).toBe(409);
    // Empty department deletes cleanly
    expect(
      (await sa.agent.delete(`/api/super-admin/departments/${bcomId}`).set('X-CSRF-Token', sa.csrf)).status,
    ).toBe(200);

    // Super Admin creates company, drive, round, registers student, sets final result -> selected
    const compId = (
      await sa.agent
        .post('/api/officer/companies')
        .set('X-CSRF-Token', sa.csrf)
        .send({ name: 'SA Corp' })
    ).body.company.id as string;

    const driveId = (
      await sa.agent
        .post('/api/officer/drives')
        .set('X-CSRF-Token', sa.csrf)
        .send({
          companyId: compId,
          title: 'Analyst Role',
          description: 'Analyst campus drive.',
          noLinkProvided: true,
          driveDate: '2027-03-10',
          deadline: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
          maxArrears: 0,
          departmentIds: [w.cseId],
          batchYears: [2026],
          rounds: [{ roundNo: 1, name: 'Final Interview', isFinal: true }],
        })
    ).body.drive.id as string;

    await sa.agent
      .post(`/api/officer/drives/${driveId}/status`)
      .set('X-CSRF-Token', sa.csrf)
      .send({ status: 'published' });

    const reg = await stu.agent
      .post(`/api/student/drives/${driveId}/register`)
      .set('X-CSRF-Token', stu.csrf);
    expect(reg.status).toBe(201);
    const appId = reg.body.application.id as string;

    const roundId = (
      await w.db.query<{ id: string }>(
        'SELECT id::text AS id FROM drive_rounds WHERE drive_id = $1 AND deleted_at IS NULL',
        [driveId],
      )
    ).rows[0]!.id;

    // Company with active drive cannot be deleted -> 409
    expect(
      (await sa.agent.delete(`/api/super-admin/companies/${compId}`).set('X-CSRF-Token', sa.csrf)).status,
    ).toBe(409);

    // Record result -> selected; then soft-delete result -> hidden, kept in DB, status recalculated, student notified
    const setRes = await sa.agent
      .put(`/api/officer/drives/${driveId}/rounds/${roundId}/results/${appId}`)
      .set('X-CSRF-Token', sa.csrf)
      .send({ outcome: 'cleared' });
    expect(setRes.body.result.status).toBe('selected');

    const delResult = await sa.agent
      .delete(`/api/officer/drives/${driveId}/rounds/${roundId}/results/${appId}`)
      .set('X-CSRF-Token', sa.csrf);
    expect(delResult.status).toBe(200);
    expect(delResult.body.result.status).toBe('registered');
    const keptResultRow = await w.db.query<{ deleted_at: string | null }>(
      'SELECT deleted_at::text AS deleted_at FROM round_results WHERE round_id = $1 AND application_id = $2',
      [roundId, appId],
    );
    expect(keptResultRow.rows[0]!.deleted_at).not.toBeNull();

    // Deleting a published drive notifies registered students, preserves application row, and then lets company be deleted
    const delDrive = await sa.agent
      .delete(`/api/super-admin/drives/${driveId}`)
      .set('X-CSRF-Token', sa.csrf);
    expect(delDrive.status).toBe(200);
    expect(delDrive.body.notifiedStudents).toBe(1);
    expect(
      (
        await w.db.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM applications WHERE id = $1',
          [appId],
        )
      ).rows[0]!.count,
    ).toBe('1');
    expect(
      (await sa.agent.delete(`/api/super-admin/companies/${compId}`).set('X-CSRF-Token', sa.csrf)).status,
    ).toBe(200);

    // Super Admin edits student CGPA, arrears, course, batchYear, registerNo -> records { from, to } in audit_log
    const editStu = await sa.agent
      .patch(`/api/super-admin/students/${w.stuCse1Id}`)
      .set('X-CSRF-Token', sa.csrf)
      .send({
        cgpa: 9.4,
        arrears: 1,
        departmentId: w.itId,
        batchYear: 2027,
        registerNo: '2027IT901',
      });
    expect(editStu.status).toBe(200);
    const auditRow = await w.db.query<{ details: Record<string, Record<string, { from: unknown; to: unknown }>> }>(
      "SELECT details FROM audit_log WHERE action = 'student.updated' ORDER BY id DESC LIMIT 1",
    );
    expect(auditRow.rows[0]!.details.changes).toEqual({
      registerNo: { from: '2026CSE001', to: '2027IT901' },
      courseId: { from: w.cseId, to: w.itId },
      batchYear: { from: 2026, to: 2027 },
      cgpa: { from: 8.8, to: 9.4 },
      arrears: { from: 0, to: 1 },
    });

    // Changing student email ends their sessions, cancels old tokens, and queues activation link to new email
    const emailEdit = await sa.agent
      .patch(`/api/super-admin/students/${w.stuCse1Id}`)
      .set('X-CSRF-Token', sa.csrf)
      .send({ email: 'ananya.sa@fake.edu' });
    expect(emailEdit.status).toBe(200);
    expect((await stu.agent.get('/api/student/profile')).status).toBe(401);
    const outboxEmails = await w.db.query<{ to_email: string }>(
      "SELECT to_email FROM email_outbox WHERE to_email = 'ananya.sa@fake.edu'",
    );
    expect(outboxEmails.rows).toHaveLength(1);

    // Deleting student frees both email and register number for reuse while keeping past application row
    const delStu = await sa.agent
      .delete(`/api/super-admin/students/${w.stuCse1Id}`)
      .set('X-CSRF-Token', sa.csrf);
    expect(delStu.status).toBe(200);
    const recreateStu = await sa.agent
      .post('/api/super-admin/students')
      .set('X-CSRF-Token', sa.csrf)
      .send({
        name: 'Reused Identity',
        email: 'ananya.sa@fake.edu',
        registerNo: '2027IT901',
        departmentId: w.itId,
        batchYear: 2027,
        cgpa: 8.0,
        arrears: 0,
      });
    expect(recreateStu.status).toBe(201);
    expect(
      (
        await w.db.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM applications WHERE id = $1',
          [appId],
        )
      ).rows[0]!.count,
    ).toBe('1');
  });
});
