import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { hashPassword } from '../src/auth/crypto.js';
import type { DbPool } from '../src/db/types.js';
import { createMailer } from '../src/mail/mailer.js';
import { LocalDiskStorage } from '../src/storage/index.js';
import { createMigratedTestDb } from './helpers/testDb.js';
import { TEST_MFA_KEY, completeMfaIfRequired } from './helpers/mfa.js';

const FAKE_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const FAKE_PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');

const openDbs: DbPool[] = [];
const tempDirs: string[] = [];

async function setupCompanyFormWorld() {
  const db = await createMigratedTestDb();
  openDbs.push(db);
  const uploadDir = await mkdtemp(join(tmpdir(), 'placement-forms-'));
  tempDirs.push(uploadDir);

  const storage = new LocalDiskStorage(uploadDir);
  const mailer = createMailer({ mode: 'memory', from: 'Test <noreply@example.edu>' });
  const env: CreateAppOptions['env'] = {
    NODE_ENV: 'test',
    PORT: 4000,
    APP_BASE_URL: 'http://localhost:5173',
    API_BASE_URL: 'http://localhost:4000',
    TRUST_PROXY: false,
    DATABASE_URL: 'postgres://unused',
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
      "INSERT INTO departments (code, name, stream) VALUES ('U-CS', 'B.Sc. Computer Science (Unaided)', 'unaided') RETURNING id",
    )
  ).rows[0]!.id;
  const itId = (
    await db.query<{ id: number }>(
      "INSERT INTO departments (code, name, stream) VALUES ('U-IT', 'B.Sc. Information Technology', 'unaided') RETURNING id",
    )
  ).rows[0]!.id;

  const password = 'ValidFakePassword!2026';
  const passwordHash = await hashPassword(password);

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
        [name, email, passwordHash, role, departmentId],
      )
    ).rows[0]!.id;

  const mkStudent = async (name: string, email: string, regNo: string, deptId = cseId) => {
    const id = await mkUser(name, email, 'student', deptId);
    await db.query(
      'INSERT INTO student_profiles (user_id, register_no, batch_year, cgpa, arrears) VALUES ($1, $2, 2026, 8.0, 0)',
      [id, regNo],
    );
    return id;
  };

  await mkUser('SA', 'sa@fake.edu', 'super_admin', null);
  await mkUser('Officer', 'officer@fake.edu', 'admin', null);
  await mkUser('Coord CS', 'coord.cs@fake.edu', 'coordinator', cseId);
  await mkUser('Coord IT', 'coord.it@fake.edu', 'coordinator', itId);

  const s1Id = await mkStudent('=SUM(1,1) Alice', 's1@fake.edu', '2026UCS001', cseId);
  const s2Id = await mkStudent('Bob NoConsent', 's2@fake.edu', '2026UCS002', cseId);
  const s3Id = await mkStudent('Cara Rejected', 's3@fake.edu', '2026UCS003', cseId);
  const s4Id = await mkStudent('Dev ForgotClick', 's4@fake.edu', '2026UCS004', cseId);
  const s5Id = await mkStudent('Eva LinkOnly', 's5@fake.edu', '2026UCS005', cseId);

  const login = async (email: string) => {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/login').send({ email, password, turnstileToken: 'ok' });
    expect(res.status, `login ${email}`).toBe(200);
    const mfa = await completeMfaIfRequired(agent, res.body);
    return { agent, csrf: mfa.csrfToken };
  };

  return { db, app, login, cseId, itId, s1Id, s2Id, s3Id, s4Id, s5Id };
}

afterEach(async () => {
  while (openDbs.length > 0) await openDbs.pop()!.close();
  while (tempDirs.length > 0) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

describe('Company registration form tracking and exports', () => {
  it('enforces full lifecycle, permissions, 48h resubmission grace, post-deadline staff confirm/CSV, result guards, consent & formula-safe CSV/ZIP exports', async () => {
    const w = await setupCompanyFormWorld();
    const sa = await w.login('sa@fake.edu');
    const off = await w.login('officer@fake.edu');
    const coordCs = await w.login('coord.cs@fake.edu');
    const coordIt = await w.login('coord.it@fake.edu');
    const s1 = await w.login('s1@fake.edu');
    const s2 = await w.login('s2@fake.edu');
    const s3 = await w.login('s3@fake.edu');
    const s4 = await w.login('s4@fake.edu');
    const s5 = await w.login('s5@fake.edu');

    // Upload resumes for s1 (will consent) and s2 (will NOT consent)
    expect(
      (
        await s1.agent
          .post('/api/student/profile/resume')
          .set('X-CSRF-Token', s1.csrf)
          .attach('file', FAKE_PDF, { filename: 'alice.pdf', contentType: 'application/pdf' })
      ).status,
    ).toBe(200);
    expect(
      (
        await s2.agent
          .post('/api/student/profile/resume')
          .set('X-CSRF-Token', s2.csrf)
          .attach('file', FAKE_PDF, { filename: 'bob.pdf', contentType: 'application/pdf' })
      ).status,
    ).toBe(200);

    const compId = (
      await off.agent
        .post('/api/officer/companies')
        .set('X-CSRF-Token', off.csrf)
        .send({ name: 'ExtForm Corp' })
    ).body.company.id as string;

    const futureDeadline = new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString();

    // Non-https URL or missing URL on company_form drive rejected
    for (const badUrl of [null, 'http://insecure.example/form']) {
      expect(
        (
          await off.agent
            .post('/api/officer/drives')
            .set('X-CSRF-Token', off.csrf)
            .send({
              companyId: compId,
              title: 'Bad Form Drive',
              driveDate: '2027-03-01',
              deadline: futureDeadline,
              registrationType: 'company_form',
              registrationUrl: badUrl,
              departmentIds: [w.cseId],
              batchYears: [2026],
            })
        ).status,
      ).toBe(400);
    }

    const driveId = (
      await off.agent
        .post('/api/officer/drives')
        .set('X-CSRF-Token', off.csrf)
        .send({
          companyId: compId,
          title: 'External Form Engineer',
          description: 'External company-form engineering drive.',
          driveDate: '2027-03-05',
          deadline: futureDeadline,
          maxArrears: 0,
          registrationType: 'company_form',
          registrationUrl: 'https://company.example/apply',
          departmentIds: [w.cseId],
          batchYears: [2026],
          rounds: [{ roundNo: 1, name: 'Online Test', isFinal: true }],
        })
    ).body.drive.id as string;

    await off.agent
      .post(`/api/officer/drives/${driveId}/status`)
      .set('X-CSRF-Token', off.csrf)
      .send({ status: 'published' });

    const roundId = (
      await w.db.query<{ id: string }>('SELECT id::text AS id FROM drive_rounds WHERE drive_id = $1', [
        driveId,
      ])
    ).rows[0]!.id;

    // Standard in-portal register is refused on company_form drives
    expect(
      (await s1.agent.post(`/api/student/drives/${driveId}/register`).set('X-CSRF-Token', s1.csrf))
        .status,
    ).toBe(400);

    // s5 ONLY opens link -> form_status='link_opened', NO applications row created!
    const openRes = await s5.agent
      .post(`/api/student/drives/${driveId}/form-opened`)
      .set('X-CSRF-Token', s5.csrf);
    expect(openRes.status).toBe(200);
    expect(openRes.body.formStatus).toBe('link_opened');
    const s5AppCount = await w.db.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM applications WHERE drive_id = $1 AND student_id = $2',
      [driveId, w.s5Id],
    );
    expect(Number(s5AppCount.rows[0]!.count)).toBe(0);

    // Disguised text file rejected for proof screenshot
    expect(
      (
        await s1.agent
          .post(`/api/student/drives/${driveId}/form-submitted`)
          .set('X-CSRF-Token', s1.csrf)
          .field('shareConsent', 'true')
          .attach('file', Buffer.from('not an image'), { filename: 'proof.png', contentType: 'image/png' })
      ).status,
    ).toBe(400);

    // s1 submits valid PNG proof WITH share consent
    const s1Sub = await s1.agent
      .post(`/api/student/drives/${driveId}/form-submitted`)
      .set('X-CSRF-Token', s1.csrf)
      .field('shareConsent', 'true')
      .attach('file', FAKE_PNG, { filename: 'alice.png', contentType: 'image/png' });
    expect(s1Sub.status).toBe(200);
    expect(s1Sub.body.formStatus).toBe('submitted');
    const proofFileId = s1Sub.body.proofFileId as string;

    // Proof screenshot visibility: owner, Officer, Super Admin ALLOWED; other student & Coordinators REFUSED
    expect((await s1.agent.get(`/api/files/${proofFileId}`)).status).toBe(200);
    expect((await off.agent.get(`/api/files/${proofFileId}`)).status).toBe(200);
    expect((await sa.agent.get(`/api/files/${proofFileId}`)).status).toBe(200);
    expect((await s2.agent.get(`/api/files/${proofFileId}`)).status).toBe(403);
    expect((await coordCs.agent.get(`/api/files/${proofFileId}`)).status).toBe(403);
    expect((await coordIt.agent.get(`/api/files/${proofFileId}`)).status).toBe(403);

    // s2 submits PDF proof WITHOUT consent
    expect(
      (
        await s2.agent
          .post(`/api/student/drives/${driveId}/form-submitted`)
          .set('X-CSRF-Token', s2.csrf)
          .field('shareConsent', 'false')
          .attach('file', FAKE_PDF, { filename: 'bob_proof.pdf', contentType: 'application/pdf' })
      ).status,
    ).toBe(200);

    // s3 submits PNG proof on time; officer rejects with reason
    expect(
      (
        await s3.agent
          .post(`/api/student/drives/${driveId}/form-submitted`)
          .set('X-CSRF-Token', s3.csrf)
          .field('shareConsent', 'true')
          .attach('file', FAKE_PNG, { filename: 'cara.png', contentType: 'image/png' })
      ).status,
    ).toBe(200);
    expect(
      (
        await off.agent
          .post(`/api/officer/drives/${driveId}/form-submissions/${w.s3Id}/reject`)
          .set('X-CSRF-Token', off.csrf)
          .send({ reason: 'Wrong email in screenshot' })
      ).status,
    ).toBe(200);

    // Coordinator sees own course form statuses + not_submitted filter (s3 rejected, s4 not_registered, s5 link_opened)
    // and IT coordinator is blocked (403)
    expect(
      (await coordIt.agent.get(`/api/coordinator/drives/${driveId}/form-tracking`)).status,
    ).toBe(403);
    const coordNotSub = await coordCs.agent.get(
      `/api/coordinator/drives/${driveId}/form-tracking?filter=not_submitted`,
    );
    expect(coordNotSub.status).toBe(200);
    const notSubRegs = coordNotSub.body.items.map((r: { registerNo: string }) => r.registerNo);
    expect(notSubRegs).toEqual(['2026UCS003', '2026UCS004', '2026UCS005']);
    expect(coordNotSub.body.items[0].proofFileId).toBeUndefined();

    // Rejected student s3 MUST be excluded from registered counts everywhere
    const offDrives = await off.agent.get('/api/officer/drives');
    expect(offDrives.body.items[0].applicationCount).toBe(2); // s1 and s2 only
    const coordOverview = await coordCs.agent.get('/api/coordinator/overview');
    expect(coordOverview.body.activeRegistrations).toBe(2);
    const coordRegs = await coordCs.agent.get(`/api/coordinator/drives/${driveId}/registrations`);
    expect(coordRegs.body.items.map((r: { registerNo: string }) => r.registerNo)).toEqual([
      '2026UCS001',
      '2026UCS002',
    ]);

    // Results blocked for rejected s3 (both API preview & DB trigger!)
    const s3AppId = (
      await w.db.query<{ id: string }>(
        'SELECT id::text AS id FROM applications WHERE drive_id = $1 AND student_id = $2',
        [driveId, w.s3Id],
      )
    ).rows[0]!.id;
    expect(
      (
        await off.agent
          .put(`/api/officer/drives/${driveId}/rounds/${roundId}/results/${s3AppId}`)
          .set('X-CSRF-Token', off.csrf)
          .send({ outcome: 'cleared' })
      ).status,
    ).toBe(400);
    await expect(
      w.db.query(
        `INSERT INTO round_results (round_id, application_id, drive_id, outcome, uploaded_by)
         VALUES ($1, $2, $3, 'cleared', (SELECT id FROM users WHERE role = 'admin' LIMIT 1))`,
        [roundId, s3AppId, driveId],
      ),
    ).rejects.toThrow(/submitted or been confirmed/i);

    // Move deadline into the past & close the drive (s3's first submission was on time, before the deadline)
    await w.db.query(
      "UPDATE drives SET deadline = now() - interval '2 hours', status = 'closed' WHERE id = $1",
      [driveId],
    );
    await w.db.query(
      "UPDATE drive_form_tracking SET first_submitted_at = now() - interval '3 hours', submitted_at = now() - interval '3 hours' WHERE drive_id = $1 AND student_id = $2",
      [driveId, w.s3Id],
    );

    // s4 (never submitted) CANNOT submit late after deadline
    expect(
      (
        await s4.agent
          .post(`/api/student/drives/${driveId}/form-submitted`)
          .set('X-CSRF-Token', s4.csrf)
          .field('shareConsent', 'false')
          .attach('file', FAKE_PNG, { filename: 'late.png', contentType: 'image/png' })
      ).status,
    ).toBe(403);

    // s3 (first submission was ON TIME, rejected <48h ago) CAN resubmit in 48h grace window!
    const s3Resub = await s3.agent
      .post(`/api/student/drives/${driveId}/form-submitted`)
      .set('X-CSRF-Token', s3.csrf)
      .field('shareConsent', 'false')
      .attach('file', FAKE_PNG, { filename: 'cara_fixed.png', contentType: 'image/png' });
    expect(s3Resub.status).toBe(200);
    expect(s3Resub.body.formStatus).toBe('submitted');

    // Officer can confirm & import company applicant CSV AFTER deadline AND after drive is closed!
    // s4 forgot to click "I have submitted" -> confirmed via CSV WITHOUT assuming shareConsent!
    const companyCsv = Buffer.from('register_no\n2026UCS001\n2026UCS004\n', 'utf8');
    const matchPrev = await off.agent
      .post(`/api/officer/drives/${driveId}/form-submissions/import/preview`)
      .set('X-CSRF-Token', off.csrf)
      .attach('file', companyCsv, { filename: 'company.csv', contentType: 'text/csv' });
    expect(matchPrev.status).toBe(200);
    expect(matchPrev.body.canConfirm).toBe(true);
    expect(matchPrev.body.matchedCount).toBe(2);

    const matchConf = await off.agent
      .post(`/api/officer/drives/${driveId}/form-submissions/import/confirm`)
      .set('X-CSRF-Token', off.csrf)
      .attach('file', companyCsv, { filename: 'company.csv', contentType: 'text/csv' });
    expect(matchConf.status, JSON.stringify(matchConf.body)).toBe(200);
    expect(matchConf.body.confirmedCount).toBe(2);

    // s4 has share_consent = FALSE; s1 retains share_consent = TRUE
    const consentCheck = await w.db.query<{ register_no: string; share_consent: boolean; form_status: string }>(
      `SELECT sp.register_no, ft.share_consent, ft.form_status::text AS form_status
       FROM drive_form_tracking ft
       JOIN student_profiles sp ON sp.user_id = ft.student_id
       WHERE ft.drive_id = $1 AND sp.register_no IN ('2026UCS001', '2026UCS004')
       ORDER BY sp.register_no`,
      [driveId],
    );
    expect(consentCheck.rows).toEqual([
      { register_no: '2026UCS001', share_consent: true, form_status: 'confirmed' },
      { register_no: '2026UCS004', share_consent: false, form_status: 'confirmed' },
    ]);

    // Officer drive details reports consenting count and missing-resume count accurately
    const detailBeforeConsent = await off.agent.get(`/api/officer/drives/${driveId}`);
    expect(detailBeforeConsent.status).toBe(200);
    expect(detailBeforeConsent.body.drive.consentedExportCount).toBe(1); // s1 (has resume)
    expect(detailBeforeConsent.body.drive.consentedMissingResumeCount).toBe(0);

    // If s3 (no resume uploaded) consents, missing-resume count becomes 1
    expect(
      (
        await s3.agent
          .patch(`/api/student/drives/${driveId}/consent`)
          .set('X-CSRF-Token', s3.csrf)
          .send({ shareConsent: true })
      ).status,
    ).toBe(200);
    const detailWithMissing = await off.agent.get(`/api/officer/drives/${driveId}`);
    expect(detailWithMissing.body.drive.consentedExportCount).toBe(2);
    expect(detailWithMissing.body.drive.consentedMissingResumeCount).toBe(1);

    // Reset s3 consent back to false so CSV/ZIP assertions remain strictly s1-only
    expect(
      (
        await s3.agent
          .patch(`/api/student/drives/${driveId}/consent`)
          .set('X-CSRF-Token', s3.csrf)
          .send({ shareConsent: false })
      ).status,
    ).toBe(200);

    // CSV export: ONLY consenting students (s1 only!) and formula injection escaped ('=SUM(1,1) Alice)
    const exportCsvRes = await off.agent.get(`/api/officer/drives/${driveId}/export/students.csv`);
    expect(exportCsvRes.status).toBe(200);
    const csvText = exportCsvRes.text;
    expect(csvText).toContain(`"'=SUM(1,1) Alice"`);
    expect(csvText).not.toContain('Bob NoConsent');
    expect(csvText).not.toContain('Dev ForgotClick');

    // Resume ZIP export: valid ZIP containing ONLY s1's resume
    const zipRes = await off.agent
      .get(`/api/officer/drives/${driveId}/export/resumes.zip`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(zipRes.status).toBe(200);
    expect(zipRes.headers['content-type']).toContain('application/zip');
    const loadedZip = await JSZip.loadAsync(zipRes.body as Buffer);
    const zipNames = Object.keys(loadedZip.files);
    expect(zipNames).toEqual(['2026UCS001_alice.pdf']);

    // Results allowed for confirmed s1 and submitted s2/s3
    const s1AppId = (
      await w.db.query<{ id: string }>(
        'SELECT id::text AS id FROM applications WHERE drive_id = $1 AND student_id = $2',
        [driveId, w.s1Id],
      )
    ).rows[0]!.id;
    expect(
      (
        await off.agent
          .put(`/api/officer/drives/${driveId}/rounds/${roundId}/results/${s1AppId}`)
          .set('X-CSRF-Token', off.csrf)
          .send({ outcome: 'cleared' })
      ).status,
    ).toBe(200);

    // Audit log recorded all staff & form actions
    const auditActions = (
      await w.db.query<{ action: string }>(
        `SELECT DISTINCT action FROM audit_log
         WHERE action IN ('form.submitted', 'form.resubmitted', 'form.rejected', 'form.csv_imported', 'drive.export_csv', 'drive.export_resumes_zip')`,
      )
    ).rows.map((r) => r.action);
    expect(new Set(auditActions)).toEqual(
      new Set([
        'form.submitted',
        'form.resubmitted',
        'form.rejected',
        'form.csv_imported',
        'drive.export_csv',
        'drive.export_resumes_zip',
      ]),
    );
  });
});
