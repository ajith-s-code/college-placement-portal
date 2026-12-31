import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { hashPassword } from '../src/auth/crypto.js';
import type { DbPool } from '../src/db/types.js';
import { createMailer, type EmailMessage, type Mailer } from '../src/mail/mailer.js';
import { enqueueDrivePublishedNotifications } from '../src/notifications/enqueue.js';
import { NotificationWorker } from '../src/notifications/worker.js';
import { formatIndiaDateTime } from '../src/utils/time.js';
import { LocalDiskStorage } from '../src/storage/index.js';
import { createMigratedTestDb } from './helpers/testDb.js';
import { TEST_MFA_KEY, completeMfaIfRequired } from './helpers/mfa.js';

const FAKE_PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');

const openDbs: DbPool[] = [];
const tempDirs: string[] = [];

async function setupWorld() {
  const db = await createMigratedTestDb();
  openDbs.push(db);
  const uploadDir = await mkdtemp(join(tmpdir(), 'placement-p4-'));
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
    MAX_RESUME_BYTES: 1024 * 1024,
    MAX_FORM_PROOF_BYTES: 1024 * 1024,
    MAX_ATTACHMENT_BYTES: 1024 * 1024,
    MAX_PREP_FILE_BYTES: 1024 * 1024,
    MAX_CSV_BYTES: 1024 * 1024,
    MAX_CSV_ROWS: 100,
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

  const cseId = (
    await db.query<{ id: number }>(
      "INSERT INTO departments (code, name) VALUES ('CSE', 'Computer Science') RETURNING id",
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

  const mkStudent = async (name: string, email: string, regNo: string, cgpa = 8.5, arrears = 0) => {
    const id = await mkUser(name, email, 'student', cseId);
    await db.query(
      `INSERT INTO student_profiles (user_id, register_no, batch_year, cgpa, arrears)
       VALUES ($1, $2, 2026, $3, $4)`,
      [id, regNo, cgpa, arrears],
    );
    return id;
  };

  await mkUser('SA', 'sa@fake.edu', 'super_admin', null);
  await mkUser('Officer', 'officer@fake.edu', 'admin', null);
  await mkUser('Coord', 'coord@fake.edu', 'coordinator', cseId);

  const s1 = await mkStudent('Alice', 's1@fake.edu', '2026CSE001');
  const s2 = await mkStudent('Bob', 's2@fake.edu', '2026CSE002');
  const s3 = await mkStudent('Cara', 's3@fake.edu', '2026CSE003');
  const s4 = await mkStudent('Dan', 's4@fake.edu', '2026CSE004');
  const sWithdrawn = await mkStudent('Eve', 's5@fake.edu', '2026CSE005');
  const sInelig = await mkStudent('Fred', 's6@fake.edu', '2026CSE006', 5.0, 2);

  const login = async (email: string) => {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/login').send({ email, password, turnstileToken: 'ok' });
    expect(res.status).toBe(200);
    const mfa = await completeMfaIfRequired(agent, res.body);
    return { agent, csrf: mfa.csrfToken };
  };

  return { db, app, storage, mailer, cseId, s1, s2, s3, s4, sWithdrawn, sInelig, login };
}

beforeAll(async () => {
  const db = await createMigratedTestDb();
  try {
    const info = await db.query<{ db_name: string; server_version: string }>(
      'SELECT current_database() AS db_name, version() AS server_version',
    );
    console.log(
      `[phase4-test-db] backend=${process.env.TEST_DATABASE_URL ? 'pg' : 'pglite'} database=${info.rows[0]!.db_name} version="${info.rows[0]!.server_version}"`,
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

describe('results engine: preview, confirm, corrections, deletion, and final-round change', () => {
  it('supports non-final upload before final round exists, rejects withdrawn/mismatches, lists missing active applicants, and recalculates on edit/delete/final-round change', async () => {
    const w = await setupWorld();
    const off = await w.login('officer@fake.edu');
    const a1 = await w.login('s1@fake.edu');
    const a2 = await w.login('s2@fake.edu');
    const a3 = await w.login('s3@fake.edu');
    const a4 = await w.login('s4@fake.edu');
    const aWd = await w.login('s5@fake.edu');

    const compId = (
      await off.agent
        .post('/api/officer/companies')
        .set('X-CSRF-Token', off.csrf)
        .send({ name: 'Results Co' })
    ).body.company.id as string;

    // Create drive WITHOUT any final round yet (allowed!)
    const driveId = (
      await off.agent
        .post('/api/officer/drives')
        .set('X-CSRF-Token', off.csrf)
        .send({
          companyId: compId,
          title: 'Graduate Engineer',
          description: 'Graduate engineer hiring drive.',
          noLinkProvided: true,
          driveDate: '2027-02-20',
          deadline: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
          maxArrears: 0,
          departmentIds: [w.cseId],
          batchYears: [2026],
          rounds: [{ roundNo: 1, name: 'Online Test', isFinal: false }],
        })
    ).body.drive.id as string;

    // Publish -> eligible students get drive notifications (ineligible does NOT)
    const pubRes = await off.agent
      .post(`/api/officer/drives/${driveId}/status`)
      .set('X-CSRF-Token', off.csrf)
      .send({ status: 'published' });
    expect(pubRes.status).toBe(200);
    expect(pubRes.body.drive.notifiedStudents).toBe(5); // s1..s5, NOT sInelig

    // Re-enqueuing drive publish creates ZERO duplicates
    expect(await enqueueDrivePublishedNotifications(w.db, driveId)).toBe(0);

    // Register s1..s4 and s5, then s5 withdraws
    const app1 = (await a1.agent.post(`/api/student/drives/${driveId}/register`).set('X-CSRF-Token', a1.csrf)).body.application.id as string;
    await a2.agent.post(`/api/student/drives/${driveId}/register`).set('X-CSRF-Token', a2.csrf);
    await a3.agent.post(`/api/student/drives/${driveId}/register`).set('X-CSRF-Token', a3.csrf);
    await a4.agent.post(`/api/student/drives/${driveId}/register`).set('X-CSRF-Token', a4.csrf);
    const appWd = (await aWd.agent.post(`/api/student/drives/${driveId}/register`).set('X-CSRF-Token', aWd.csrf)).body.application.id as string;
    await aWd.agent.post(`/api/student/drives/${driveId}/withdraw`).set('X-CSRF-Token', aWd.csrf);

    const r1Id = (
      await w.db.query<{ id: string }>(
        'SELECT id::text AS id FROM drive_rounds WHERE drive_id = $1 AND round_no = 1',
        [driveId],
      )
    ).rows[0]!.id;

    // Bad CSV includes withdrawn student, unknown reg no, and duplicate
    const badCsv = Buffer.from(
      [
        'register_no,outcome',
        '2026CSE001,cleared',
        '2026CSE005,cleared', // withdrawn!
        '2026UNKNOWN,cleared',
        '2026CSE001,not_cleared', // duplicate
      ].join('\n'),
      'utf8',
    );
    const badPreview = await off.agent
      .post(`/api/officer/drives/${driveId}/rounds/${r1Id}/results/preview`)
      .set('X-CSRF-Token', off.csrf)
      .attach('file', badCsv, { filename: 'r1-bad.csv', contentType: 'text/csv' });
    expect(badPreview.status).toBe(200);
    expect(badPreview.body.canConfirm).toBe(false);
    expect(badPreview.body.mismatches).toHaveLength(3);
    expect(badPreview.body.missingActiveApplicants.map((m: { registerNo: string }) => m.registerNo)).toEqual([
      '2026CSE002',
      '2026CSE003',
      '2026CSE004',
    ]);

    // Confirm on bad CSV aborts atomically
    expect(
      (
        await off.agent
          .post(`/api/officer/drives/${driveId}/rounds/${r1Id}/results/confirm`)
          .set('X-CSRF-Token', off.csrf)
          .attach('file', badCsv, { filename: 'r1-bad.csv', contentType: 'text/csv' })
      ).status,
    ).toBe(400);

    // Single PUT also blocks withdrawn application
    expect(
      (
        await off.agent
          .put(`/api/officer/drives/${driveId}/rounds/${r1Id}/results/${appWd}`)
          .set('X-CSRF-Token', off.csrf)
          .send({ outcome: 'cleared' })
      ).status,
    ).toBe(400);

    // Valid partial Round 1 CSV (s4 intentionally omitted -> listed in missingActiveApplicants!)
    const r1Csv = Buffer.from(
      [
        'register_no,outcome',
        '2026CSE001,cleared',
        '2026CSE002,not_cleared',
        '2026CSE003,absent',
      ].join('\n'),
      'utf8',
    );
    const r1Preview = await off.agent
      .post(`/api/officer/drives/${driveId}/rounds/${r1Id}/results/preview`)
      .set('X-CSRF-Token', off.csrf)
      .attach('file', r1Csv, { filename: 'r1.csv', contentType: 'text/csv' });
    expect(r1Preview.status).toBe(200);
    expect(r1Preview.body.canConfirm).toBe(true);
    expect(r1Preview.body.missingActiveApplicants.map((m: { registerNo: string }) => m.registerNo)).toEqual([
      '2026CSE004',
    ]);

    const r1Confirm = await off.agent
      .post(`/api/officer/drives/${driveId}/rounds/${r1Id}/results/confirm`)
      .set('X-CSRF-Token', off.csrf)
      .attach('file', r1Csv, { filename: 'r1.csv', contentType: 'text/csv' });
    expect(r1Confirm.status).toBe(200);
    expect(r1Confirm.body.savedCount).toBe(3);

    const checkStatuses = async () => {
      const rows = await w.db.query<{ register_no: string; status: string }>(
        `SELECT sp.register_no, a.status::text AS status
         FROM applications a
         JOIN student_profiles sp ON sp.user_id = a.student_id
         WHERE a.drive_id = $1
         ORDER BY sp.register_no`,
        [driveId],
      );
      return Object.fromEntries(rows.rows.map((r) => [r.register_no, r.status]));
    };

    expect(await checkStatuses()).toEqual({
      '2026CSE001': 'shortlisted',
      '2026CSE002': 'rejected',
      '2026CSE003': 'rejected',
      '2026CSE004': 'registered',
      '2026CSE005': 'withdrawn',
    });

    // Re-uploading the exact same CSV creates ZERO duplicate notifications
    const notifCountBefore = Number(
      (await w.db.query<{ count: string }>('SELECT count(*)::text AS count FROM notifications')).rows[0]!.count,
    );
    await off.agent
      .post(`/api/officer/drives/${driveId}/rounds/${r1Id}/results/confirm`)
      .set('X-CSRF-Token', off.csrf)
      .attach('file', r1Csv, { filename: 'r1.csv', contentType: 'text/csv' });
    const notifCountAfter = Number(
      (await w.db.query<{ count: string }>('SELECT count(*)::text AS count FROM notifications')).rows[0]!.count,
    );
    expect(notifCountAfter).toBe(notifCountBefore);

    // Add Round 2 as final round, upload s1 cleared -> selected!
    await off.agent
      .put(`/api/officer/drives/${driveId}/rounds`)
      .set('X-CSRF-Token', off.csrf)
      .send({
        rounds: [
          { roundNo: 1, name: 'Online Test', isFinal: false },
          { roundNo: 2, name: 'Final Interview', isFinal: true },
        ],
      });
    const r2Id = (
      await w.db.query<{ id: string }>(
        'SELECT id::text AS id FROM drive_rounds WHERE drive_id = $1 AND round_no = 2',
        [driveId],
      )
    ).rows[0]!.id;

    const r2Res = await off.agent
      .put(`/api/officer/drives/${driveId}/rounds/${r2Id}/results/${app1}`)
      .set('X-CSRF-Token', off.csrf)
      .send({ outcome: 'cleared' });
    expect(r2Res.status).toBe(200);
    expect(r2Res.body.result.status).toBe('selected');

    // Change final round from Round 2 to a NEW Round 3 -> s1 recalculates from selected -> shortlisted & notified!
    const s1NotifBefore = Number(
      (await w.db.query<{ count: string }>('SELECT count(*)::text AS count FROM notifications WHERE user_id = $1', [w.s1])).rows[0]!.count,
    );
    await off.agent
      .put(`/api/officer/drives/${driveId}/rounds`)
      .set('X-CSRF-Token', off.csrf)
      .send({
        rounds: [
          { roundNo: 1, name: 'Online Test', isFinal: false },
          { roundNo: 2, name: 'Technical Interview', isFinal: false },
          { roundNo: 3, name: 'HR Final', isFinal: true },
        ],
      });
    expect((await checkStatuses())['2026CSE001']).toBe('shortlisted');
    const s1NotifAfter = Number(
      (await w.db.query<{ count: string }>('SELECT count(*)::text AS count FROM notifications WHERE user_id = $1', [w.s1])).rows[0]!.count,
    );
    expect(s1NotifAfter).toBe(s1NotifBefore + 1);

    // Correct Round 1 for s2 from not_cleared -> cleared -> rejected -> shortlisted & notified!
    const app2Id = (
      await w.db.query<{ id: string }>(
        'SELECT id::text AS id FROM applications WHERE drive_id = $1 AND student_id = $2',
        [driveId, w.s2],
      )
    ).rows[0]!.id;
    const s2NotifBefore = Number(
      (await w.db.query<{ count: string }>('SELECT count(*)::text AS count FROM notifications WHERE user_id = $1', [w.s2])).rows[0]!.count,
    );
    const fixS2 = await off.agent
      .put(`/api/officer/drives/${driveId}/rounds/${r1Id}/results/${app2Id}`)
      .set('X-CSRF-Token', off.csrf)
      .send({ outcome: 'cleared' });
    expect(fixS2.status).toBe(200);
    expect(fixS2.body.result.status).toBe('shortlisted');
    const s2NotifAfter = Number(
      (await w.db.query<{ count: string }>('SELECT count(*)::text AS count FROM notifications WHERE user_id = $1', [w.s2])).rows[0]!.count,
    );
    expect(s2NotifAfter).toBe(s2NotifBefore + 1);

    // Delete s2's Round 1 result -> shortlisted -> registered & notified!
    const delS2 = await off.agent
      .delete(`/api/officer/drives/${driveId}/rounds/${r1Id}/results/${app2Id}`)
      .set('X-CSRF-Token', off.csrf);
    expect(delS2.status).toBe(200);
    expect(delS2.body.result.status).toBe('registered');

    // In-app notification isolation: s2 cannot mark s1's notification read
    const s1NotifId = (
      await w.db.query<{ id: string }>(
        'SELECT id::text AS id FROM notifications WHERE user_id = $1 LIMIT 1',
        [w.s1],
      )
    ).rows[0]!.id;
    expect(
      (await a2.agent.post(`/api/notifications/${s1NotifId}/read`).set('X-CSRF-Token', a2.csrf)).status,
    ).toBe(404);
    expect(
      (await a1.agent.post(`/api/notifications/${s1NotifId}/read`).set('X-CSRF-Token', a1.csrf)).status,
    ).toBe(200);
  });

  it('notifies newly eligible students when a published drive eligibility changes without duplicating existing alerts', async () => {
    const w = await setupWorld();
    const off = await w.login('officer@fake.edu');

    const itDeptId = (
      await w.db.query<{ id: number }>(
        "INSERT INTO departments (code, name) VALUES ('IT', 'Information Technology') RETURNING id",
      )
    ).rows[0]!.id;
    const itUserId = (
      await w.db.query<{ id: string }>(
        `INSERT INTO users (name, email, password_hash, role, department_id, must_change_password, is_active, activated_at)
         VALUES ('IT Student', 'it1@fake.edu', 'hash', 'student', $1, FALSE, TRUE, now())
         RETURNING id::text AS id`,
        [itDeptId],
      )
    ).rows[0]!.id;
    await w.db.query(
      `INSERT INTO student_profiles (user_id, register_no, batch_year, cgpa, arrears)
       VALUES ($1, '2026IT001', 2026, 8.2, 0)`,
      [itUserId],
    );

    const compId = (
      await off.agent
        .post('/api/officer/companies')
        .set('X-CSRF-Token', off.csrf)
        .send({ name: 'Expand Co' })
    ).body.company.id as string;

    const driveId = (
      await off.agent
        .post('/api/officer/drives')
        .set('X-CSRF-Token', off.csrf)
        .send({
          companyId: compId,
          title: 'Platform Engineer',
          description: 'Platform engineering hiring drive.',
          noLinkProvided: true,
          driveDate: '2027-02-25',
          deadline: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
          maxArrears: 0,
          departmentIds: [w.cseId],
          batchYears: [2026],
        })
    ).body.drive.id as string;

    // Publish for CSE only -> 5 CSE eligible notified (not sInelig, not IT student)
    const pubRes = await off.agent
      .post(`/api/officer/drives/${driveId}/status`)
      .set('X-CSRF-Token', off.csrf)
      .send({ status: 'published' });
    expect(pubRes.body.drive.notifiedStudents).toBe(5);

    // Add IT department -> ONLY the 1 newly eligible IT student is notified (no duplicates!)
    const addItRes = await off.agent
      .patch(`/api/officer/drives/${driveId}`)
      .set('X-CSRF-Token', off.csrf)
      .send({ departmentIds: [w.cseId, itDeptId] });
    expect(addItRes.status).toBe(200);
    expect(addItRes.body.drive.notifiedStudents).toBe(1);

    // Remove arrear limit -> ONLY sInelig (2 arrears) is notified
    const relaxRes = await off.agent
      .patch(`/api/officer/drives/${driveId}`)
      .set('X-CSRF-Token', off.csrf)
      .send({ maxArrears: null });
    expect(relaxRes.status).toBe(200);
    expect(relaxRes.body.drive.notifiedStudents).toBe(1);

    // Re-saving same eligibility -> ZERO new notifications
    const repeatRes = await off.agent
      .patch(`/api/officer/drives/${driveId}`)
      .set('X-CSRF-Token', off.csrf)
      .send({ maxArrears: null });
    expect(repeatRes.body.drive.notifiedStudents).toBe(0);

    // Total drive_published notifications = exactly 7 (1 per eligible student)
    const total = Number(
      (
        await w.db.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM notifications WHERE drive_id = $1',
          [driveId],
        )
      ).rows[0]!.count,
    );
    expect(total).toBe(7);
  });

  it('formats drive deadlines in India time inside saved alerts and queued emails', async () => {
    expect(formatIndiaDateTime('2027-02-05T11:30:00.000Z')).toBe('5 Feb 2027, 5:00 pm');
    expect(formatIndiaDateTime('2027-02-05 04:00:00+05:30')).toBe('5 Feb 2027, 4:00 am');
    expect(formatIndiaDateTime('2027-09-11 18:35:00+00')).toBe('12 Sep 2027, 12:05 am');

    const w = await setupWorld();
    const off = await w.login('officer@fake.edu');
    const compId = (
      await off.agent
        .post('/api/officer/companies')
        .set('X-CSRF-Token', off.csrf)
        .send({ name: 'IST Format Co' })
    ).body.company.id as string;

    const deadlineUtc = '2027-02-05T11:30:00.000Z'; // 5 Feb 2027, 5:00 pm IST
    const driveId = (
      await off.agent
        .post('/api/officer/drives')
        .set('X-CSRF-Token', off.csrf)
        .send({
          companyId: compId,
          title: 'Analyst',
          description: 'Analyst hiring drive.',
          noLinkProvided: true,
          driveDate: '2027-02-20',
          deadline: deadlineUtc,
          maxArrears: 1,
          departmentIds: [w.cseId],
          batchYears: [2026],
        })
    ).body.drive.id as string;

    const pubRes = await off.agent
      .post(`/api/officer/drives/${driveId}/status`)
      .set('X-CSRF-Token', off.csrf)
      .send({ status: 'published' });
    expect(pubRes.status).toBe(200);
    expect(pubRes.body.drive.notifiedStudents).toBeGreaterThan(0);

    const saved = await w.db.query<{ message: string }>(
      'SELECT message FROM notifications WHERE drive_id = $1 LIMIT 1',
      [driveId],
    );
    expect(saved.rows[0]!.message).toContain('Registration closes on 5 Feb 2027, 5:00 pm.');
    expect(saved.rows[0]!.message).not.toMatch(/\d{4}-\d{2}-\d{2}/);

    const worker = new NotificationWorker({ db: w.db, mailer: w.mailer, batchSize: 10 });
    await worker.runOnce();
    const outbox = w.mailer.getOutbox!();
    expect(outbox.length).toBeGreaterThan(0);
    expect(outbox[0]!.text).toContain('Registration closes on 5 Feb 2027, 5:00 pm.');
    expect(outbox[0]!.text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});

describe('preparation materials CRUD and search', () => {
  it('enforces officer-only writes, https:// links, file upload validation, and category/keyword search', async () => {
    const w = await setupWorld();
    const off = await w.login('officer@fake.edu');
    const stu = await w.login('s1@fake.edu');
    const coord = await w.login('coord@fake.edu');

    // Student & coordinator refused on writes
    expect(
      (
        await stu.agent
          .post('/api/prep')
          .set('X-CSRF-Token', stu.csrf)
          .send({ title: 'Bad', category: 'aptitude', contentUrl: 'https://example.edu' })
      ).status,
    ).toBe(403);
    expect(
      (
        await coord.agent
          .post('/api/prep')
          .set('X-CSRF-Token', coord.csrf)
          .send({ title: 'Bad', category: 'aptitude', contentUrl: 'https://example.edu' })
      ).status,
    ).toBe(403);

    // Reject http:// external link
    expect(
      (
        await off.agent
          .post('/api/prep')
          .set('X-CSRF-Token', off.csrf)
          .send({ title: 'Insecure', category: 'aptitude', contentUrl: 'http://example.edu' })
      ).status,
    ).toBe(400);

    // Create HTTPS link & uploaded PDF
    const linkRes = await off.agent
      .post('/api/prep')
      .set('X-CSRF-Token', off.csrf)
      .send({
        title: 'SQL Joins Cheat Sheet',
        category: 'technical',
        contentUrl: 'https://prep.example/sql',
      });
    expect(linkRes.status).toBe(201);

    const fileRes = await off.agent
      .post('/api/prep/upload')
      .set('X-CSRF-Token', off.csrf)
      .field('title', 'Aptitude Formulas PDF')
      .field('category', 'aptitude')
      .attach('file', FAKE_PDF, { filename: 'formulas.pdf', contentType: 'application/pdf' });
    expect(fileRes.status).toBe(201);
    const prepFileId = fileRes.body.material.fileId as string;

    // Student searches by category & keyword, downloads prep file
    const byCat = await stu.agent.get('/api/prep?category=technical');
    expect(byCat.status).toBe(200);
    expect(byCat.body.items.map((m: { title: string }) => m.title)).toEqual(['SQL Joins Cheat Sheet']);

    const byQuery = await stu.agent.get('/api/prep?q=formulas');
    expect(byQuery.body.items).toHaveLength(1);

    expect((await stu.agent.get(`/api/files/${prepFileId}`)).status).toBe(200);
    expect((await request(w.app).get(`/api/files/${prepFileId}`)).status).toBe(401);

    // Soft-delete prep material: hidden from Prep list, preserved in DB/storage for history
    expect(
      (
        await off.agent
          .delete(`/api/prep/${fileRes.body.material.id}`)
          .set('X-CSRF-Token', off.csrf)
      ).status,
    ).toBe(200);
    expect((await stu.agent.get('/api/prep?q=formulas')).body.items).toHaveLength(0);
    expect((await stu.agent.get(`/api/prep/${fileRes.body.material.id}`)).status).toBe(404);
    expect((await stu.agent.get(`/api/files/${prepFileId}`)).status).toBe(404);
    expect((await off.agent.get(`/api/files/${prepFileId}`)).status).toBe(200);
  });
});

describe('background notification worker: dual concurrency, retries, failure cap, crash recovery', () => {
  it('delivers each email exactly once when two workers run simultaneously', async () => {
    const w = await setupWorld();
    const sentEmails: EmailMessage[] = [];
    const sharedMailer: Mailer = {
      async sendMail(msg) {
        // Small async delay to maximize overlap between concurrent workers
        await new Promise((r) => setTimeout(r, 20));
        sentEmails.push(msg);
      },
    };

    // Enqueue 4 distinct notifications
    for (const [uid, key] of [
      [w.s1, 'ev:1'],
      [w.s2, 'ev:2'],
      [w.s3, 'ev:3'],
      [w.s4, 'ev:4'],
    ] as const) {
      await w.db.query(
        `INSERT INTO notifications (user_id, subject, message, event_key)
         VALUES ($1, 'Sub', 'Msg', $2)`,
        [uid, key],
      );
    }

    const workerA = new NotificationWorker({ db: w.db, mailer: sharedMailer, workerId: 'worker-A', batchSize: 10 });
    const workerB = new NotificationWorker({ db: w.db, mailer: sharedMailer, workerId: 'worker-B', batchSize: 10 });

    const [resA, resB] = await Promise.all([workerA.runOnce(), workerB.runOnce()]);
    expect(resA.sent + resB.sent).toBe(4);
    expect(sentEmails).toHaveLength(4);
    expect(new Set(sentEmails.map((m) => m.to)).size).toBe(4);

    // Next run claims nothing
    const resAgain = await workerA.runOnce();
    expect(resAgain.claimed).toBe(0);
  });

  it('retries failed emails with backoff, marks permanently failed at maxAttempts, and recovers expired leases', async () => {
    const w = await setupWorld();
    let calls = 0;
    const flakyMailer: Mailer = {
      async sendMail() {
        calls += 1;
        throw new Error('SMTP 550 temporary failure');
      },
    };

    const notifId = (
      await w.db.query<{ id: string }>(
        `INSERT INTO notifications (user_id, subject, message, event_key)
         VALUES ($1, 'Retry Sub', 'Retry Msg', 'ev:retry')
         RETURNING id::text AS id`,
        [w.s1],
      )
    ).rows[0]!.id;

    const worker = new NotificationWorker({
      db: w.db,
      mailer: flakyMailer,
      maxAttempts: 2,
      baseBackoffSeconds: 60,
    });

    // Attempt 1 -> retry with future next_retry_at
    const t1 = await worker.runOnce();
    expect(t1).toEqual({ claimed: 1, sent: 0, retried: 1, failed: 0 });
    const after1 = (
      await w.db.query<{ email_status: string; email_attempts: number; last_error: string }>(
        'SELECT email_status::text AS email_status, email_attempts, last_error FROM notifications WHERE id = $1',
        [notifId],
      )
    ).rows[0]!;
    expect(after1.email_status).toBe('retry');
    expect(after1.email_attempts).toBe(1);
    expect(after1.last_error).toContain('SMTP 550');

    // Immediately running again does NOT retry yet (backoff honored)
    expect((await worker.runOnce()).claimed).toBe(0);
    expect(calls).toBe(1);

    // Simulate backoff elapsed -> Attempt 2 exhausts maxAttempts -> failed
    await w.db.query("UPDATE notifications SET next_retry_at = now() - interval '1 second' WHERE id = $1", [notifId]);
    const t2 = await worker.runOnce();
    expect(t2).toEqual({ claimed: 1, sent: 0, retried: 0, failed: 1 });
    const after2 = (
      await w.db.query<{ email_status: string; email_attempts: number }>(
        'SELECT email_status::text AS email_status, email_attempts FROM notifications WHERE id = $1',
        [notifId],
      )
    ).rows[0]!;
    expect(after2).toEqual({ email_status: 'failed', email_attempts: 2 });

    // Crash recovery: row stuck with expired lease from a crashed worker is reclaimed & sent
    const crashedId = (
      await w.db.query<{ id: string }>(
        `INSERT INTO notifications (user_id, subject, message, event_key, claimed_by, claimed_until)
         VALUES ($1, 'Crash Sub', 'Crash Msg', 'ev:crash', 'dead-worker', now() - interval '5 seconds')
         RETURNING id::text AS id`,
        [w.s2],
      )
    ).rows[0]!.id;

    const recoveryWorker = new NotificationWorker({
      db: w.db,
      mailer: w.mailer,
      workerId: 'recovery-worker',
    });
    const rec = await recoveryWorker.runOnce();
    expect(rec.sent).toBe(1);
    const recovered = (
      await w.db.query<{ email_status: string; emailed_at: string | null; claimed_by: string | null }>(
        'SELECT email_status::text AS email_status, emailed_at::text AS emailed_at, claimed_by FROM notifications WHERE id = $1',
        [crashedId],
      )
    ).rows[0]!;
    expect(recovered.email_status).toBe('sent');
    expect(recovered.emailed_at).not.toBeNull();
    expect(recovered.claimed_by).toBeNull();
  });
});
