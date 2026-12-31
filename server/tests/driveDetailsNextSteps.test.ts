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
const FAKE_WEBP = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00', 'binary');
const NOT_AN_IMAGE = Buffer.from('not an image file', 'utf8');

const openDbs: DbPool[] = [];
const tempDirs: string[] = [];

async function setupWorld(overrides?: { uploadsEnabled?: boolean }) {
  const db = await createMigratedTestDb();
  openDbs.push(db);
  const uploadDir = await mkdtemp(join(tmpdir(), 'placement-drive18-'));
  tempDirs.push(uploadDir);

  const uploadsEnabled = overrides?.uploadsEnabled ?? true;
  const storage = uploadsEnabled ? new LocalDiskStorage(uploadDir) : undefined;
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
    UPLOADS_ENABLED: uploadsEnabled,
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

  const mkStudent = async (name: string, email: string, regNo: string, deptId: number, cgpa: number | null = null) => {
    const id = await mkUser(name, email, 'student', deptId);
    await db.query(
      `INSERT INTO student_profiles (user_id, register_no, batch_year, cgpa, arrears)
       VALUES ($1, $2, 2026, $3, 0)`,
      [id, regNo, cgpa],
    );
    return id;
  };

  const officerId = await mkUser('Officer', 'officer@fake.edu', 'admin', null);
  await mkUser('CS Coord', 'coord.cs@fake.edu', 'coordinator', csId);
  await mkUser('Eng Coord', 'coord.eng@fake.edu', 'coordinator', engId);

  const regId = await mkStudent('Reg Student', 'reg@fake.edu', '2026UCS001', csId, null);
  const eligId = await mkStudent('Unreg Student', 'unreg@fake.edu', '2026UCS002', csId, 9.0);
  const wdId = await mkStudent('Withdrawn Student', 'wd@fake.edu', '2026UCS003', csId, 8.0);
  const rejResId = await mkStudent('Rejected Result', 'rejres@fake.edu', '2026UCS004', csId, 8.0);
  const otherId = await mkStudent('Eng Student', 'eng@fake.edu', '2026ENG001', engId, 8.0);
  const subId = await mkStudent('Submitted Form', 'sub@fake.edu', '2026UCS005', csId, 8.0);
  const confId = await mkStudent('Confirmed Form', 'conf@fake.edu', '2026UCS006', csId, 8.0);
  const rejFormId = await mkStudent('Rejected Form', 'rejform@fake.edu', '2026UCS007', csId, 8.0);

  const companyId = (
    await db.query<{ id: string }>(
      "INSERT INTO companies (name) VALUES ('Acme Corp (Fake)') RETURNING id::text AS id",
    )
  ).rows[0]!.id;

  const login = async (email: string) => {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/login').send({ email, password, turnstileToken: 'ok' });
    expect(res.status).toBe(200);
    const mfa = await completeMfaIfRequired(agent, res.body);
    return { agent, csrf: mfa.csrfToken };
  };

  return {
    db,
    app,
    csId,
    engId,
    officerId,
    companyId,
    regId,
    eligId,
    wdId,
    rejResId,
    otherId,
    subId,
    confId,
    rejFormId,
    login,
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

describe('Drive publish requirements, optional images, and Next steps', () => {
  it('enforces description and link/no-link on publish while keeping optional fields and legacy edits working', async () => {
    const { db, csId, companyId, login } = await setupWorld();
    const officer = await login('officer@fake.edu');
    const regStudent = await login('reg@fake.edu');
    const deadline = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();

    // Create incomplete draft: no description, no companyLink, noLinkProvided=false, no location/package/rounds/cgpaNote
    const createRes = await officer.agent
      .post('/api/officer/drives')
      .set('x-csrf-token', officer.csrf)
      .send({
        companyId,
        title: 'Graduate Trainee',
        driveDate: '2027-02-20',
        deadline,
        departmentIds: [csId],
        batchYears: [2026],
      });
    expect(createRes.status).toBe(201);
    const driveId = createRes.body.drive.id as string;

    // Publish fails without description and company link / noLinkProvided
    const failPub1 = await officer.agent
      .post(`/api/officer/drives/${driveId}/status`)
      .set('x-csrf-token', officer.csrf)
      .send({ status: 'published' });
    expect(failPub1.status).toBe(400);
    expect(failPub1.body.error).toMatch(/description/i);
    expect(failPub1.body.error).toMatch(/no link provided/i);

    // Add description + noLinkProvided=true, keep package/location/rounds/images/cgpaNote empty
    const patchRes = await officer.agent
      .patch(`/api/officer/drives/${driveId}`)
      .set('x-csrf-token', officer.csrf)
      .send({
        description: 'Campus software role.',
        noLinkProvided: true,
        cgpaNote: 'Company prefers 7.5+ CGPA (info only)',
      });
    expect(patchRes.status).toBe(200);

    // Publish now succeeds without images, package, location, or rounds
    const okPub = await officer.agent
      .post(`/api/officer/drives/${driveId}/status`)
      .set('x-csrf-token', officer.csrf)
      .send({ status: 'published' });
    expect(okPub.status).toBe(200);

    // Student with NULL CGPA can still see & register despite cgpaNote
    const stuDetail = await regStudent.agent.get(`/api/student/drives/${driveId}`);
    expect(stuDetail.status).toBe(200);
    expect(stuDetail.body.drive.cgpaNote).toBe('Company prefers 7.5+ CGPA (info only)');
    expect(stuDetail.body.drive.location).toBeNull();
    expect(stuDetail.body.drive.packageDetails).toBeNull();
    expect(stuDetail.body.drive.rounds).toEqual([]);
    expect(
      (
        await regStudent.agent
          .post(`/api/student/drives/${driveId}/register`)
          .set('x-csrf-token', regStudent.csrf)
          .send({ shareConsent: false })
      ).status,
    ).toBe(201);

    // Simulate legacy published drive missing description and noLinkProvided=false:
    // unrelated edits must NOT be blocked and must return warnings instead.
    await db.query(
      'UPDATE drives SET description = NULL, company_link = NULL, no_link_provided = FALSE WHERE id = $1',
      [driveId],
    );
    const legacyPatch = await officer.agent
      .patch(`/api/officer/drives/${driveId}`)
      .set('x-csrf-token', officer.csrf)
      .send({ location: 'Chennai' });
    expect(legacyPatch.status).toBe(200);
    expect(legacyPatch.body.drive.warnings.length).toBeGreaterThanOrEqual(2);
  });

  it('validates drive images (PNG/WebP/size/max 5) and enforces visibility', async () => {
    const { csId, companyId, login } = await setupWorld();
    const officer = await login('officer@fake.edu');
    const regStudent = await login('reg@fake.edu');
    const otherStudent = await login('eng@fake.edu');
    const csCoord = await login('coord.cs@fake.edu');
    const engCoord = await login('coord.eng@fake.edu');

    const createRes = await officer.agent
      .post('/api/officer/drives')
      .set('x-csrf-token', officer.csrf)
      .send({
        companyId,
        title: 'Image Test Drive',
        description: 'Testing image uploads.',
        companyLink: 'https://acme.example/careers',
        driveDate: '2027-02-20',
        deadline: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
        departmentIds: [csId],
        batchYears: [2026],
      });
    const driveId = createRes.body.drive.id as string;
    await officer.agent
      .post(`/api/officer/drives/${driveId}/status`)
      .set('x-csrf-token', officer.csrf)
      .send({ status: 'published' });

    // Reject spoofed non-image
    expect(
      (
        await officer.agent
          .post(`/api/officer/drives/${driveId}/images`)
          .set('x-csrf-token', officer.csrf)
          .attach('file', NOT_AN_IMAGE, { filename: 'bad.png', contentType: 'image/png' })
      ).status,
    ).toBe(400);

    // Accept PNG and WebP
    const pngRes = await officer.agent
      .post(`/api/officer/drives/${driveId}/images`)
      .set('x-csrf-token', officer.csrf)
      .attach('file', FAKE_PNG, { filename: 'poster.png', contentType: 'image/png' });
    expect(pngRes.status).toBe(201);
    const pngFileId = pngRes.body.image.fileId as string;

    const webpRes = await officer.agent
      .post(`/api/officer/drives/${driveId}/images`)
      .set('x-csrf-token', officer.csrf)
      .attach('file', FAKE_WEBP, { filename: 'banner.webp', contentType: 'image/webp' });
    expect(webpRes.status).toBe(201);

    // Access control on drive image
    expect((await regStudent.agent.get(`/api/files/${pngFileId}?inline=1`)).status).toBe(200);
    expect((await csCoord.agent.get(`/api/files/${pngFileId}?inline=1`)).status).toBe(200);
    expect((await otherStudent.agent.get(`/api/files/${pngFileId}?inline=1`)).status).toBe(403);
    expect((await engCoord.agent.get(`/api/files/${pngFileId}?inline=1`)).status).toBe(403);

    // Max 5 images enforced
    for (let i = 0; i < 3; i += 1) {
      expect(
        (
          await officer.agent
            .post(`/api/officer/drives/${driveId}/images`)
            .set('x-csrf-token', officer.csrf)
            .attach('file', FAKE_PNG, { filename: `extra-${i}.png`, contentType: 'image/png' })
        ).status,
      ).toBe(201);
    }
    expect(
      (
        await officer.agent
          .post(`/api/officer/drives/${driveId}/images`)
          .set('x-csrf-token', officer.csrf)
          .attach('file', FAKE_PNG, { filename: 'sixth.png', contentType: 'image/png' })
      ).status,
    ).toBe(400);

    // Remove works
    expect(
      (
        await officer.agent
          .delete(`/api/officer/drives/${driveId}/images/${pngRes.body.image.id}`)
          .set('x-csrf-token', officer.csrf)
      ).status,
    ).toBe(200);
  });

  it('strictly gates Next steps and QR images for in-portal drives (excluding withdrawn, rejected result, unregistered, cross-dept)', async () => {
    const { db, csId, companyId, regId, wdId, rejResId, eligId, officerId, login } =
      await setupWorld();
    const officer = await login('officer@fake.edu');
    const regStu = await login('reg@fake.edu');
    const unregStu = await login('unreg@fake.edu');
    const wdStu = await login('wd@fake.edu');
    const rejResStu = await login('rejres@fake.edu');
    const csCoord = await login('coord.cs@fake.edu');
    const engCoord = await login('coord.eng@fake.edu');

    const createRes = await officer.agent
      .post('/api/officer/drives')
      .set('x-csrf-token', officer.csrf)
      .send({
        companyId,
        title: 'In-Portal Next Steps Drive',
        description: 'Software role.',
        companyLink: 'https://acme.example/apply',
        driveDate: '2027-02-20',
        deadline: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
        departmentIds: [csId],
        batchYears: [2026],
      });
    const driveId = createRes.body.drive.id as string;
    await officer.agent
      .post(`/api/officer/drives/${driveId}/status`)
      .set('x-csrf-token', officer.csrf)
      .send({ status: 'published' });

    // Seed statuses: registered, withdrawn, rejected result
    await db.query("INSERT INTO applications (drive_id, student_id, status) VALUES ($1, $2, 'registered')", [driveId, regId]);
    const wdApp = await db.query<{ id: string }>(
      "INSERT INTO applications (drive_id, student_id, status) VALUES ($1, $2, 'registered') RETURNING id::text AS id",
      [driveId, wdId],
    );
    await db.query("UPDATE applications SET status = 'withdrawn' WHERE id = $1", [wdApp.rows[0]!.id]);
    const rejApp = await db.query<{ id: string }>(
      "INSERT INTO applications (drive_id, student_id, status) VALUES ($1, $2, 'registered') RETURNING id::text AS id",
      [driveId, rejResId],
    );
    await db.query("UPDATE applications SET status = 'rejected' WHERE id = $1", [rejApp.rows[0]!.id]);

    // Upload QR image (max 3 enforced)
    const imgRes = await officer.agent
      .post(`/api/officer/drives/${driveId}/next-steps/images`)
      .set('x-csrf-token', officer.csrf)
      .attach('file', FAKE_PNG, { filename: 'qr.png', contentType: 'image/png' });
    expect(imgRes.status).toBe(201);
    const qrFileId = imgRes.body.image.fileId as string;

    // Post Next steps with notifyStudents = true
    const postRes = await officer.agent
      .put(`/api/officer/drives/${driveId}/next-steps`)
      .set('x-csrf-token', officer.csrf)
      .send({
        instructions: 'Scan the QR code to join the interview briefing.',
        linkUrl: 'https://acme.example/briefing',
        notifyStudents: true,
      });
    expect(postRes.status).toBe(200);
    expect(postRes.body.notifiedStudents).toBe(1);

    // Check exactly who received the Next steps alert
    const notifUsers = await db.query<{ user_id: string }>(
      "SELECT user_id::text AS user_id FROM notifications WHERE drive_id = $1 AND event_key LIKE 'next_steps:%'",
      [driveId],
    );
    expect(notifUsers.rows.map((r) => r.user_id)).toEqual([regId]);
    expect(notifUsers.rows.map((r) => r.user_id)).not.toContain(wdId);
    expect(notifUsers.rows.map((r) => r.user_id)).not.toContain(rejResId);
    expect(notifUsers.rows.map((r) => r.user_id)).not.toContain(eligId);

    // Visibility checks on drive detail API AND QR file download
    expect((await regStu.agent.get(`/api/student/drives/${driveId}`)).body.drive.nextSteps?.instructions).toMatch(/Scan the QR/);
    expect((await regStu.agent.get(`/api/files/${qrFileId}?inline=1`)).status).toBe(200);
    expect((await csCoord.agent.get(`/api/coordinator/drives/${driveId}/details`)).body.drive.nextSteps?.instructions).toMatch(/Scan the QR/);
    expect((await csCoord.agent.get(`/api/files/${qrFileId}?inline=1`)).status).toBe(200);

    // Excluded users get null nextSteps & 403 on QR image
    expect((await unregStu.agent.get(`/api/student/drives/${driveId}`)).body.drive.nextSteps).toBeNull();
    expect((await unregStu.agent.get(`/api/files/${qrFileId}?inline=1`)).status).toBe(403);
    expect((await wdStu.agent.get(`/api/student/drives/${driveId}`)).body.drive.nextSteps).toBeNull();
    expect((await wdStu.agent.get(`/api/files/${qrFileId}?inline=1`)).status).toBe(403);
    expect((await rejResStu.agent.get(`/api/student/drives/${driveId}`)).body.drive.nextSteps).toBeNull();
    expect((await rejResStu.agent.get(`/api/files/${qrFileId}?inline=1`)).status).toBe(403);
    expect((await engCoord.agent.get(`/api/coordinator/drives/${driveId}/details`)).status).toBe(404);
    expect((await engCoord.agent.get(`/api/files/${qrFileId}?inline=1`)).status).toBe(403);

    // Updating with notifyStudents = false sends zero additional notifications
    const silentUpdate = await officer.agent
      .put(`/api/officer/drives/${driveId}/next-steps`)
      .set('x-csrf-token', officer.csrf)
      .send({
        instructions: 'Updated briefing time: 10 am.',
        notifyStudents: false,
      });
    expect(silentUpdate.status).toBe(200);
    expect(silentUpdate.body.notifiedStudents).toBe(0);

    void officerId;
  });

  it('allows Submitted & Confirmed students on company-form drives to see Next steps, while blocking Rejected forms', async () => {
    const { db, csId, companyId, subId, confId, rejFormId, officerId, login } = await setupWorld();
    const officer = await login('officer@fake.edu');
    const subStu = await login('sub@fake.edu');
    const confStu = await login('conf@fake.edu');
    const rejStu = await login('rejform@fake.edu');

    const createRes = await officer.agent
      .post('/api/officer/drives')
      .set('x-csrf-token', officer.csrf)
      .send({
        companyId,
        title: 'Company Form Next Steps Drive',
        description: 'External form role.',
        registrationType: 'company_form',
        registrationUrl: 'https://acme.example/external-form',
        driveDate: '2027-02-20',
        deadline: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
        departmentIds: [csId],
        batchYears: [2026],
      });
    const driveId = createRes.body.drive.id as string;
    await officer.agent
      .post(`/api/officer/drives/${driveId}/status`)
      .set('x-csrf-token', officer.csrf)
      .send({ status: 'published' });

    await db.query(
      "INSERT INTO drive_form_tracking (drive_id, student_id, form_status, first_submitted_at, submitted_at) VALUES ($1, $2, 'submitted', now(), now())",
      [driveId, subId],
    );
    await db.query(
      "INSERT INTO drive_form_tracking (drive_id, student_id, form_status, first_submitted_at, submitted_at, reviewed_by, reviewed_at, confirmed_via) VALUES ($1, $2, 'confirmed', now(), now(), $3, now(), 'manual')",
      [driveId, confId, officerId],
    );
    await db.query(
      "INSERT INTO applications (drive_id, student_id, status) VALUES ($1, $2, 'registered')",
      [driveId, confId],
    );
    await db.query(
      "INSERT INTO drive_form_tracking (drive_id, student_id, form_status, first_submitted_at, submitted_at, reviewed_by, reviewed_at, rejection_reason) VALUES ($1, $2, 'rejected', now(), now(), $3, now(), 'Unclear screenshot')",
      [driveId, rejFormId, officerId],
    );

    const postRes = await officer.agent
      .put(`/api/officer/drives/${driveId}/next-steps`)
      .set('x-csrf-token', officer.csrf)
      .send({
        instructions: 'Bring two copies of your resume.',
        notifyStudents: true,
      });
    expect(postRes.status).toBe(200);
    expect(postRes.body.notifiedStudents).toBe(2);

    const notified = await db.query<{ user_id: string }>(
      "SELECT user_id::text AS user_id FROM notifications WHERE drive_id = $1 AND event_key LIKE 'next_steps:%'",
      [driveId],
    );
    expect(notified.rows.map((r) => r.user_id).sort()).toEqual([subId, confId].sort());
    expect(notified.rows.map((r) => r.user_id)).not.toContain(rejFormId);

    expect((await subStu.agent.get(`/api/student/drives/${driveId}`)).body.drive.nextSteps?.instructions).toMatch(/resume/);
    expect((await confStu.agent.get(`/api/student/drives/${driveId}`)).body.drive.nextSteps?.instructions).toMatch(/resume/);
    expect((await rejStu.agent.get(`/api/student/drives/${driveId}`)).body.drive.nextSteps).toBeNull();
  });

  it('blocks drive and Next steps image uploads when UPLOADS_ENABLED=false while allowing publish & Next steps text', async () => {
    const { csId, companyId, login } = await setupWorld({ uploadsEnabled: false });
    const officer = await login('officer@fake.edu');

    const createRes = await officer.agent
      .post('/api/officer/drives')
      .set('x-csrf-token', officer.csrf)
      .send({
        companyId,
        title: 'Demo No-Image Drive',
        description: 'Works cleanly without images.',
        noLinkProvided: true,
        driveDate: '2027-02-20',
        deadline: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
        departmentIds: [csId],
        batchYears: [2026],
      });
    const driveId = createRes.body.drive.id as string;

    expect(
      (
        await officer.agent
          .post(`/api/officer/drives/${driveId}/images`)
          .set('x-csrf-token', officer.csrf)
          .attach('file', FAKE_PNG, { filename: 'poster.png', contentType: 'image/png' })
      ).status,
    ).toBe(403);

    expect(
      (
        await officer.agent
          .post(`/api/officer/drives/${driveId}/next-steps/images`)
          .set('x-csrf-token', officer.csrf)
          .attach('file', FAKE_PNG, { filename: 'qr.png', contentType: 'image/png' })
      ).status,
    ).toBe(403);

    expect(
      (
        await officer.agent
          .post(`/api/officer/drives/${driveId}/status`)
          .set('x-csrf-token', officer.csrf)
          .send({ status: 'published' })
      ).status,
    ).toBe(200);

    expect(
      (
        await officer.agent
          .put(`/api/officer/drives/${driveId}/next-steps`)
          .set('x-csrf-token', officer.csrf)
          .send({ instructions: 'Text-only next step works in demo mode.' })
      ).status,
    ).toBe(200);
  });
});
