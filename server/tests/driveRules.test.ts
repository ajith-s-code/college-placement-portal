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
import { createMigratedTestDb } from './helpers/testDb.js';
import { TEST_MFA_KEY, completeMfaIfRequired } from './helpers/mfa.js';

const FAKE_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

const openDbs: DbPool[] = [];
const tempDirs: string[] = [];

async function setupWorld() {
  const db = await createMigratedTestDb();
  openDbs.push(db);
  const uploadDir = await mkdtemp(join(tmpdir(), 'placement-rules-'));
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

  const mkStudent = async (
    name: string,
    email: string,
    regNo: string,
    deptId: number,
    batchYear = 2026,
    arrears = 0,
  ) => {
    const id = await mkUser(name, email, 'student', deptId);
    await db.query(
      `INSERT INTO student_profiles (user_id, register_no, batch_year, cgpa, arrears)
       VALUES ($1, $2, $3, NULL, $4)`,
      [id, regNo, batchYear, arrears],
    );
    return id;
  };

  await mkUser('Officer', 'officer@fake.edu', 'admin', null);
  const s1Id = await mkStudent('CS Arrear Zero', 'cs1@fake.edu', '2026CS001', csId, 2026, 0);
  const s2Id = await mkStudent('CS Two Arrears', 'cs2@fake.edu', '2026CS002', csId, 2026, 2);
  const s3Id = await mkStudent('Eng Batch 2027', 'eng1@fake.edu', '2027ENG001', engId, 2027, 0);

  const companyId = (
    await db.query<{ id: string }>(
      "INSERT INTO companies (name) VALUES ('RuleTest Corp') RETURNING id::text AS id",
    )
  ).rows[0]!.id;

  const login = async (email: string) => {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/login').send({ email, password, turnstileToken: 'ok' });
    expect(res.status).toBe(200);
    const mfa = await completeMfaIfRequired(agent, res.body);
    return { agent, csrf: mfa.csrfToken };
  };

  const createPublishedDrive = async (
    officer: { agent: request.SuperAgentTest; csrf: string },
    opts?: {
      registrationType?: 'in_portal' | 'company_form';
      registrationUrl?: string;
      departmentIds?: number[];
      batchYears?: number[];
      maxArrears?: number | null;
      driveDate?: string;
      deadline?: string;
      rounds?: Array<{ roundNo: number; name: string; isFinal: boolean }>;
    },
  ) => {
    const registrationType = opts?.registrationType ?? 'in_portal';
    const driveRes = await officer.agent
      .post('/api/officer/drives')
      .set('X-CSRF-Token', officer.csrf)
      .send({
        companyId,
        title: 'Rule Test Role',
        description: 'Fake campus drive description for rule testing.',
        driveDate: opts?.driveDate ?? '2027-02-15',
        deadline: opts?.deadline ?? '2027-02-10T17:00:00+05:30',
        maxArrears: opts?.maxArrears !== undefined ? opts.maxArrears : 3,
        registrationType,
        registrationUrl:
          registrationType === 'company_form'
            ? (opts?.registrationUrl ?? 'https://company.example/apply')
            : null,
        noLinkProvided: registrationType === 'in_portal',
        departmentIds: opts?.departmentIds ?? [csId, engId],
        batchYears: opts?.batchYears ?? [2026, 2027],
        rounds: opts?.rounds ?? [
          { roundNo: 1, name: 'Aptitude', isFinal: false },
          { roundNo: 2, name: 'Technical', isFinal: false },
          { roundNo: 3, name: 'HR Final', isFinal: true },
        ],
      });
    expect(driveRes.status).toBe(201);
    const driveId = driveRes.body.drive.id as string;

    const pubRes = await officer.agent
      .post(`/api/officer/drives/${driveId}/status`)
      .set('X-CSRF-Token', officer.csrf)
      .send({ status: 'published' });
    expect(pubRes.status).toBe(200);

    const detailRes = await officer.agent.get(`/api/officer/drives/${driveId}`);
    expect(detailRes.status).toBe(200);
    return { driveId, rounds: detailRes.body.drive.rounds as Array<{ id: string; roundNo: number; name: string; isFinal: boolean }> };
  };

  return {
    db,
    csId,
    engId,
    companyId,
    s1Id,
    s2Id,
    s3Id,
    login,
    createPublishedDrive,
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

describe('Drive and result business rules (1-8)', () => {
  it('1. requires deadline to be before the end of the drive date in India time', async () => {
    const w = await setupWorld();
    const officer = await w.login('officer@fake.edu');

    // Exactly midnight at the start of the NEXT day in IST (2027-02-16 00:00:00+05:30) must fail.
    const nextDayCreate = await officer.agent
      .post('/api/officer/drives')
      .set('X-CSRF-Token', officer.csrf)
      .send({
        companyId: w.companyId,
        title: 'Late Deadline Drive',
        description: 'Drive description.',
        driveDate: '2027-02-15',
        deadline: '2027-02-16T00:00:00+05:30',
        noLinkProvided: true,
        departmentIds: [w.csId],
        batchYears: [2026],
      });
    expect(nextDayCreate.status).toBe(400);

    // Same boundary expressed in UTC (2027-02-15T18:30:00Z = 2027-02-16T00:00:00+05:30) must fail.
    const utcBoundaryCreate = await officer.agent
      .post('/api/officer/drives')
      .set('X-CSRF-Token', officer.csrf)
      .send({
        companyId: w.companyId,
        title: 'UTC Boundary Drive',
        description: 'Drive description.',
        driveDate: '2027-02-15',
        deadline: '2027-02-15T18:30:00Z',
        noLinkProvided: true,
        departmentIds: [w.csId],
        batchYears: [2026],
      });
    expect(utcBoundaryCreate.status).toBe(400);

    // Valid deadline at 23:59:59+05:30 on drive date succeeds.
    const validCreate = await officer.agent
      .post('/api/officer/drives')
      .set('X-CSRF-Token', officer.csrf)
      .send({
        companyId: w.companyId,
        title: 'Valid Deadline Drive',
        description: 'Drive description.',
        driveDate: '2027-02-15',
        deadline: '2027-02-15T23:59:59+05:30',
        noLinkProvided: true,
        departmentIds: [w.csId],
        batchYears: [2026],
      });
    expect(validCreate.status).toBe(201);
    const driveId = validCreate.body.drive.id as string;

    // PATCH moving deadline past drive date end IST must fail.
    const badDeadlinePatch = await officer.agent
      .patch(`/api/officer/drives/${driveId}`)
      .set('X-CSRF-Token', officer.csrf)
      .send({ deadline: '2027-02-16T09:00:00+05:30' });
    expect(badDeadlinePatch.status).toBe(400);

    // PATCH moving driveDate earlier than existing deadline must fail.
    const badDatePatch = await officer.agent
      .patch(`/api/officer/drives/${driveId}`)
      .set('X-CSRF-Token', officer.csrf)
      .send({ driveDate: '2027-02-14' });
    expect(badDatePatch.status).toBe(400);
  });

  it('2. notifies registered students when a published drive is cancelled', async () => {
    const w = await setupWorld();
    const officer = await w.login('officer@fake.edu');
    const s1 = await w.login('cs1@fake.edu');

    const { driveId } = await w.createPublishedDrive(officer);
    const reg = await s1.agent
      .post(`/api/student/drives/${driveId}/register`)
      .set('X-CSRF-Token', s1.csrf)
      .send({ shareConsent: true });
    expect(reg.status).toBe(201);

    const cancelRes = await officer.agent
      .post(`/api/officer/drives/${driveId}/status`)
      .set('X-CSRF-Token', officer.csrf)
      .send({ status: 'cancelled' });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.drive.notifiedStudents).toBe(1);

    const notifs = await w.db.query<{ subject: string }>(
      `SELECT subject FROM notifications WHERE drive_id = $1 AND user_id = $2 AND event_key LIKE 'drive_cancelled:%'`,
      [driveId, w.s1Id],
    );
    expect(notifs.rows).toHaveLength(1);
    expect(notifs.rows[0]!.subject).toMatch(/cancel/i);
  });

  it('3. notifies registered students when a published drive deadline or drive date changes', async () => {
    const w = await setupWorld();
    const officer = await w.login('officer@fake.edu');
    const s1 = await w.login('cs1@fake.edu');

    const { driveId } = await w.createPublishedDrive(officer);
    const reg = await s1.agent
      .post(`/api/student/drives/${driveId}/register`)
      .set('X-CSRF-Token', s1.csrf)
      .send({ shareConsent: false });
    expect(reg.status).toBe(201);

    const patchDeadline = await officer.agent
      .patch(`/api/officer/drives/${driveId}`)
      .set('X-CSRF-Token', officer.csrf)
      .send({ deadline: '2027-02-12T17:00:00+05:30' });
    expect(patchDeadline.status).toBe(200);

    const deadlineNotifs = await w.db.query<{ message: string }>(
      `SELECT message FROM notifications WHERE drive_id = $1 AND user_id = $2 AND event_key LIKE 'drive_schedule_changed:%'`,
      [driveId, w.s1Id],
    );
    expect(deadlineNotifs.rows).toHaveLength(1);
    expect(deadlineNotifs.rows[0]!.message).toContain('12 Feb 2027');

    // Repeating exact same deadline sends no duplicate.
    await officer.agent
      .patch(`/api/officer/drives/${driveId}`)
      .set('X-CSRF-Token', officer.csrf)
      .send({ deadline: '2027-02-12T17:00:00+05:30' });
    const afterDup = await w.db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM notifications WHERE drive_id = $1 AND user_id = $2 AND event_key LIKE 'drive_schedule_changed:%'`,
      [driveId, w.s1Id],
    );
    expect(Number(afterDup.rows[0]!.cnt)).toBe(1);

    // Changing driveDate sends a second notification.
    const patchDate = await officer.agent
      .patch(`/api/officer/drives/${driveId}`)
      .set('X-CSRF-Token', officer.csrf)
      .send({ driveDate: '2027-02-18' });
    expect(patchDate.status).toBe(200);

    const afterDateChange = await w.db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM notifications WHERE drive_id = $1 AND user_id = $2 AND event_key LIKE 'drive_schedule_changed:%'`,
      [driveId, w.s1Id],
    );
    expect(Number(afterDateChange.rows[0]!.cnt)).toBe(2);
  });

  it('4. reports registered students who would become ineligible and refuses eligibility changes until resolved', async () => {
    const w = await setupWorld();
    const officer = await w.login('officer@fake.edu');
    const s1 = await w.login('cs1@fake.edu');
    const s2 = await w.login('cs2@fake.edu');
    const s3 = await w.login('eng1@fake.edu');

    const { driveId } = await w.createPublishedDrive(officer, {
      departmentIds: [w.csId, w.engId],
      batchYears: [2026, 2027],
      maxArrears: 3,
    });

    for (const s of [s1, s2, s3]) {
      const r = await s.agent
        .post(`/api/student/drives/${driveId}/register`)
        .set('X-CSRF-Token', s.csrf)
        .send({ shareConsent: false });
      expect(r.status).toBe(201);
    }

    // Proposed change drops Eng dept, drops batch 2027, and lowers maxArrears to 1.
    const previewRes = await officer.agent
      .post(`/api/officer/drives/${driveId}/eligibility-check`)
      .set('X-CSRF-Token', officer.csrf)
      .send({ departmentIds: [w.csId], batchYears: [2026], maxArrears: 1 });
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.canSave).toBe(false);
    const affectedRegs = (previewRes.body.affectedStudents as Array<{ registerNo: string }>).map(
      (x) => x.registerNo,
    );
    expect(affectedRegs.sort()).toEqual(['2026CS002', '2027ENG001']);

    // Direct PATCH must be refused with 409 and list affectedStudents without mutating DB.
    const patchRes = await officer.agent
      .patch(`/api/officer/drives/${driveId}`)
      .set('X-CSRF-Token', officer.csrf)
      .send({ departmentIds: [w.csId], batchYears: [2026], maxArrears: 1 });
    expect(patchRes.status).toBe(409);
    const patchAffected = (
      patchRes.body.details.affectedStudents as Array<{ registerNo: string }>
    ).map((x) => x.registerNo);
    expect(patchAffected.sort()).toEqual(['2026CS002', '2027ENG001']);

    const checkDb = await w.db.query<{ max_arrears: number }>(
      'SELECT max_arrears FROM drives WHERE id = $1',
      [driveId],
    );
    expect(checkDb.rows[0]!.max_arrears).toBe(3);

    // Once incompatible students withdraw, the eligibility change succeeds.
    await s2.agent.post(`/api/student/drives/${driveId}/withdraw`).set('X-CSRF-Token', s2.csrf);
    await s3.agent.post(`/api/student/drives/${driveId}/withdraw`).set('X-CSRF-Token', s3.csrf);

    const okPatch = await officer.agent
      .patch(`/api/officer/drives/${driveId}`)
      .set('X-CSRF-Token', officer.csrf)
      .send({ departmentIds: [w.csId], batchYears: [2026], maxArrears: 1 });
    expect(okPatch.status).toBe(200);
  });

  it('5. blocks changing registration type once anyone has registered or opened the form', async () => {
    const w = await setupWorld();
    const officer = await w.login('officer@fake.edu');
    const s1 = await w.login('cs1@fake.edu');

    // Case A: in_portal -> company_form blocked after a student registers.
    const inPortal = await w.createPublishedDrive(officer, { registrationType: 'in_portal' });
    await s1.agent
      .post(`/api/student/drives/${inPortal.driveId}/register`)
      .set('X-CSRF-Token', s1.csrf)
      .send({ shareConsent: false });

    const blockA = await officer.agent
      .patch(`/api/officer/drives/${inPortal.driveId}`)
      .set('X-CSRF-Token', officer.csrf)
      .send({ registrationType: 'company_form', registrationUrl: 'https://company.example/form' });
    expect(blockA.status).toBe(409);

    // Case B: company_form -> in_portal blocked after a student only opens the form link.
    const formDrive = await w.createPublishedDrive(officer, {
      registrationType: 'company_form',
      registrationUrl: 'https://company.example/apply',
    });
    const openRes = await s1.agent
      .post(`/api/student/drives/${formDrive.driveId}/form-opened`)
      .set('X-CSRF-Token', s1.csrf);
    expect(openRes.status).toBe(200);

    const blockB = await officer.agent
      .patch(`/api/officer/drives/${formDrive.driveId}`)
      .set('X-CSRF-Token', officer.csrf)
      .send({ registrationType: 'in_portal', noLinkProvided: true });
    expect(blockB.status).toBe(409);

    // Unused drive with no registrations or form opens can still switch type.
    const freshDrive = await w.createPublishedDrive(officer, { registrationType: 'in_portal' });
    const allowSwitch = await officer.agent
      .patch(`/api/officer/drives/${freshDrive.driveId}`)
      .set('X-CSRF-Token', officer.csrf)
      .send({ registrationType: 'company_form', registrationUrl: 'https://company.example/new' });
    expect(allowSwitch.status).toBe(200);

    // Also keep FAKE_PNG referenced so unused lint never fires.
    expect(FAKE_PNG.byteLength).toBeGreaterThan(0);
  });

  it('6. requires all earlier rounds cleared before recording a later round result, and guards earlier corrections', async () => {
    const w = await setupWorld();
    const officer = await w.login('officer@fake.edu');
    const s1 = await w.login('cs1@fake.edu');

    const { driveId, rounds } = await w.createPublishedDrive(officer);
    const reg = await s1.agent
      .post(`/api/student/drives/${driveId}/register`)
      .set('X-CSRF-Token', s1.csrf)
      .send({ shareConsent: false });
    const appId = reg.body.application.id as string;

    const r1 = rounds.find((r) => r.roundNo === 1)!;
    const r2 = rounds.find((r) => r.roundNo === 2)!;
    const r3 = rounds.find((r) => r.roundNo === 3)!;

    // Recording Round 2 result when Round 1 has no result must be rejected.
    const skipR1 = await officer.agent
      .put(`/api/officer/drives/${driveId}/rounds/${r2.id}/results/${appId}`)
      .set('X-CSRF-Token', officer.csrf)
      .send({ outcome: 'cleared' });
    expect(skipR1.status).toBe(400);

    // CSV preview for Round 2 without Round 1 cleared must flag a mismatch.
    const csvSkip = Buffer.from('register_no,outcome\n2026CS001,cleared\n', 'utf8');
    const skipPreview = await officer.agent
      .post(`/api/officer/drives/${driveId}/rounds/${r2.id}/results/preview`)
      .set('X-CSRF-Token', officer.csrf)
      .attach('file', csvSkip, { filename: 'r2.csv', contentType: 'text/csv' });
    expect(skipPreview.status).toBe(200);
    expect(skipPreview.body.canConfirm).toBe(false);
    expect(skipPreview.body.mismatchCount).toBe(1);

    // Clear R1, then clear R2, then clear R3 (final).
    expect(
      (
        await officer.agent
          .put(`/api/officer/drives/${driveId}/rounds/${r1.id}/results/${appId}`)
          .set('X-CSRF-Token', officer.csrf)
          .send({ outcome: 'cleared' })
      ).status,
    ).toBe(200);
    expect(
      (
        await officer.agent
          .put(`/api/officer/drives/${driveId}/rounds/${r2.id}/results/${appId}`)
          .set('X-CSRF-Token', officer.csrf)
          .send({ outcome: 'cleared' })
      ).status,
    ).toBe(200);
    expect(
      (
        await officer.agent
          .put(`/api/officer/drives/${driveId}/rounds/${r3.id}/results/${appId}`)
          .set('X-CSRF-Token', officer.csrf)
          .send({ outcome: 'cleared' })
      ).status,
    ).toBe(200);

    // Correcting R1 to not_cleared while R2/R3 results exist must be blocked (409).
    const badCorrection = await officer.agent
      .put(`/api/officer/drives/${driveId}/rounds/${r1.id}/results/${appId}`)
      .set('X-CSRF-Token', officer.csrf)
      .send({ outcome: 'not_cleared' });
    expect(badCorrection.status).toBe(409);

    // Deleting R1 result while R2/R3 results exist must be blocked (409).
    const badDelete = await officer.agent
      .delete(`/api/officer/drives/${driveId}/rounds/${r1.id}/results/${appId}`)
      .set('X-CSRF-Token', officer.csrf);
    expect(badDelete.status).toBe(409);

    // CSV changing R1 to absent while later results exist must flag mismatch.
    const csvRevert = Buffer.from('register_no,outcome\n2026CS001,absent\n', 'utf8');
    const revertPreview = await officer.agent
      .post(`/api/officer/drives/${driveId}/rounds/${r1.id}/results/preview`)
      .set('X-CSRF-Token', officer.csrf)
      .attach('file', csvRevert, { filename: 'r1.csv', contentType: 'text/csv' });
    expect(revertPreview.status).toBe(200);
    expect(revertPreview.body.canConfirm).toBe(false);
    expect(revertPreview.body.mismatchCount).toBe(1);

    // Once R3 and R2 are deleted, R1 can be safely corrected to not_cleared.
    expect(
      (
        await officer.agent
          .delete(`/api/officer/drives/${driveId}/rounds/${r3.id}/results/${appId}`)
          .set('X-CSRF-Token', officer.csrf)
      ).status,
    ).toBe(200);
    expect(
      (
        await officer.agent
          .delete(`/api/officer/drives/${driveId}/rounds/${r2.id}/results/${appId}`)
          .set('X-CSRF-Token', officer.csrf)
      ).status,
    ).toBe(200);
    const okCorrection = await officer.agent
      .put(`/api/officer/drives/${driveId}/rounds/${r1.id}/results/${appId}`)
      .set('X-CSRF-Token', officer.csrf)
      .send({ outcome: 'not_cleared' });
    expect(okCorrection.status).toBe(200);
    expect(okCorrection.body.result.status).toBe('rejected');
  });

  it('7. allows results only for published or closed drives', async () => {
    const w = await setupWorld();
    const officer = await w.login('officer@fake.edu');
    const s1 = await w.login('cs1@fake.edu');

    // Draft drive with a round
    const draftRes = await officer.agent
      .post('/api/officer/drives')
      .set('X-CSRF-Token', officer.csrf)
      .send({
        companyId: w.companyId,
        title: 'Draft Role',
        description: 'Draft description.',
        driveDate: '2027-02-15',
        deadline: '2027-02-10T17:00:00+05:30',
        noLinkProvided: true,
        departmentIds: [w.csId],
        batchYears: [2026],
        rounds: [{ roundNo: 1, name: 'Test', isFinal: true }],
      });
    const draftId = draftRes.body.drive.id as string;
    const draftDetail = await officer.agent.get(`/api/officer/drives/${draftId}`);
    const draftRoundId = draftDetail.body.drive.rounds[0].id as string;

    const csv = Buffer.from('register_no,outcome\n2026CS001,cleared\n', 'utf8');
    const draftPreview = await officer.agent
      .post(`/api/officer/drives/${draftId}/rounds/${draftRoundId}/results/preview`)
      .set('X-CSRF-Token', officer.csrf)
      .attach('file', csv, { filename: 'r.csv', contentType: 'text/csv' });
    expect(draftPreview.status).toBe(400);

    // Cancelled drive that had a student registered before cancellation
    const { driveId: cancelledId, rounds: cRounds } = await w.createPublishedDrive(officer);
    const reg = await s1.agent
      .post(`/api/student/drives/${cancelledId}/register`)
      .set('X-CSRF-Token', s1.csrf)
      .send({ shareConsent: false });
    const appId = reg.body.application.id as string;
    await officer.agent
      .post(`/api/officer/drives/${cancelledId}/status`)
      .set('X-CSRF-Token', officer.csrf)
      .send({ status: 'cancelled' });

    const cancelledPut = await officer.agent
      .put(`/api/officer/drives/${cancelledId}/rounds/${cRounds[0]!.id}/results/${appId}`)
      .set('X-CSRF-Token', officer.csrf)
      .send({ outcome: 'cleared' });
    expect(cancelledPut.status).toBe(400);

    const cancelledPreview = await officer.agent
      .post(`/api/officer/drives/${cancelledId}/rounds/${cRounds[0]!.id}/results/preview`)
      .set('X-CSRF-Token', officer.csrf)
      .attach('file', csv, { filename: 'r.csv', contentType: 'text/csv' });
    expect(cancelledPreview.status).toBe(400);
  });

  it('8. does not return deleted rounds after saving rounds', async () => {
    const w = await setupWorld();
    const officer = await w.login('officer@fake.edu');
    const { driveId } = await w.createPublishedDrive(officer, {
      rounds: [
        { roundNo: 1, name: 'Aptitude', isFinal: false },
        { roundNo: 2, name: 'Group Discussion', isFinal: false },
        { roundNo: 3, name: 'Interview', isFinal: true },
      ],
    });

    const saveRes = await officer.agent
      .put(`/api/officer/drives/${driveId}/rounds`)
      .set('X-CSRF-Token', officer.csrf)
      .send({
        rounds: [
          { roundNo: 1, name: 'Aptitude', isFinal: false },
          { roundNo: 2, name: 'Interview', isFinal: true },
        ],
      });
    expect(saveRes.status).toBe(200);
    const returned = saveRes.body.rounds as Array<{ roundNo: number; name: string; isFinal: boolean }>;
    expect(returned).toHaveLength(2);
    expect(returned.map((r) => r.name)).toEqual(['Aptitude', 'Interview']);
  });
});
