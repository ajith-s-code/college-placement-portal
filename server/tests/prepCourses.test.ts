import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { hashPassword } from '../src/auth/crypto.js';
import { CURATED_PREP_LINKS, syncCuratedPrepLinks } from '../src/db/prepLinks.js';
import { FAKE_DEPARTMENTS } from '../src/db/seed.js';
import type { DbPool } from '../src/db/types.js';
import { createMailer } from '../src/mail/mailer.js';
import { LocalDiskStorage } from '../src/storage/index.js';
import { createMigratedTestDb } from './helpers/testDb.js';
import { TEST_MFA_KEY, completeMfaIfRequired } from './helpers/mfa.js';

const FAKE_PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');

const openDbs: DbPool[] = [];
const tempDirs: string[] = [];

async function setupWorld() {
  const db = await createMigratedTestDb();
  openDbs.push(db);
  const uploadDir = await mkdtemp(join(tmpdir(), 'placement-prep-'));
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

  const deptIdsByCode = new Map<string, number>();
  for (const dept of FAKE_DEPARTMENTS) {
    const id = (
      await db.query<{ id: number }>(
        `INSERT INTO departments (code, name, stream)
         VALUES ($1, $2, $3::department_stream)
         RETURNING id`,
        [dept.code, dept.name, dept.stream],
      )
    ).rows[0]!.id;
    deptIdsByCode.set(dept.code, id);
  }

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

  const mkStudent = async (name: string, email: string, regNo: string, deptCode: string) => {
    const id = await mkUser(name, email, 'student', deptIdsByCode.get(deptCode)!);
    await db.query(
      `INSERT INTO student_profiles (user_id, register_no, batch_year, cgpa, arrears)
       VALUES ($1, $2, 2026, NULL, 0)`,
      [id, regNo],
    );
    return id;
  };

  await mkUser('SA', 'sa@fake.edu', 'super_admin', null);
  const officerId = await mkUser('Officer', 'officer@fake.edu', 'admin', null);
  await mkUser('CS Coord', 'coord.cs@fake.edu', 'coordinator', deptIdsByCode.get('U-CS')!);
  await mkUser('ComBI Coord', 'coord.bi@fake.edu', 'coordinator', deptIdsByCode.get('U-COMBI')!);

  await mkStudent('CS Student', 'cs@fake.edu', '2026UCS001', 'U-CS');
  await mkStudent('AI Student', 'ai@fake.edu', '2026UAIML001', 'U-AIML');
  await mkStudent('Banking Student', 'bi@fake.edu', '2026UCOMBI001', 'U-COMBI');
  await mkStudent('Chem Student', 'chem@fake.edu', '2026ACHEM001', 'A-CHEM');
  await mkStudent('Botany Student', 'bot@fake.edu', '2026ABOT001', 'A-BOT');
  await mkStudent('Fashion Student', 'cdf@fake.edu', '2026UCDF001', 'U-CDF');

  const login = async (email: string) => {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/login').send({ email, password, turnstileToken: 'ok' });
    expect(res.status).toBe(200);
    const mfa = await completeMfaIfRequired(agent, res.body);
    return { agent, csrf: mfa.csrfToken };
  };

  return { db, app, officerId, deptIdsByCode, login };
}

afterEach(async () => {
  while (openDbs.length > 0) {
    await openDbs.pop()!.close();
  }
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Course-wise preparation materials', () => {
  it('enforces course filtering on lists, direct ID lookups, and uploaded files', async () => {
    const { deptIdsByCode, login } = await setupWorld();
    const officer = await login('officer@fake.edu');
    const csStudent = await login('cs@fake.edu');
    const biStudent = await login('bi@fake.edu');
    const csCoord = await login('coord.cs@fake.edu');
    const biCoord = await login('coord.bi@fake.edu');

    const uCsId = deptIdsByCode.get('U-CS')!;
    const uComBiId = deptIdsByCode.get('U-COMBI')!;

    // Reject course-specific material with zero selected courses
    const badRes = await officer.agent
      .post('/api/prep')
      .set('x-csrf-token', officer.csrf)
      .send({
        title: 'Invalid empty course link',
        category: 'technical',
        contentUrl: 'https://example.edu/none',
        isAllCourses: false,
        departmentIds: [],
      });
    expect(badRes.status).toBe(400);

    // Create common material
    const commonRes = await officer.agent
      .post('/api/prep')
      .set('x-csrf-token', officer.csrf)
      .send({
        title: 'Common Aptitude Guide',
        category: 'aptitude',
        contentUrl: 'https://example.edu/common',
        isAllCourses: true,
        departmentIds: [],
      });
    expect(commonRes.status).toBe(201);
    const commonId = commonRes.body.material.id as string;

    // Create Banking-only link
    const bankLinkRes = await officer.agent
      .post('/api/prep')
      .set('x-csrf-token', officer.csrf)
      .send({
        title: 'Banking KYC Guide',
        category: 'technical',
        contentUrl: 'https://example.edu/kyc',
        isAllCourses: false,
        departmentIds: [uComBiId],
      });
    expect(bankLinkRes.status).toBe(201);
    const bankLinkId = bankLinkRes.body.material.id as string;

    // Upload Banking-only PDF file
    const bankFileRes = await officer.agent
      .post('/api/prep/upload')
      .set('x-csrf-token', officer.csrf)
      .field('title', 'Banking PDF Notes')
      .field('category', 'technical')
      .field('isAllCourses', 'false')
      .field('departmentIds', JSON.stringify([uComBiId]))
      .attach('file', FAKE_PDF, { filename: 'banking.pdf', contentType: 'application/pdf' });
    expect(bankFileRes.status).toBe(201);
    const bankFileMaterialId = bankFileRes.body.material.id as string;
    const bankFileId = bankFileRes.body.material.fileId as string;

    // CS student sees only common material
    const csList = await csStudent.agent.get('/api/prep');
    expect(csList.status).toBe(200);
    expect(csList.body.items.map((i: { id: string }) => i.id)).toEqual([commonId]);

    // CS student gets 403 on direct ID & file download for Banking materials
    expect((await csStudent.agent.get(`/api/prep/${bankLinkId}`)).status).toBe(403);
    expect((await csStudent.agent.get(`/api/prep/${bankFileMaterialId}`)).status).toBe(403);
    expect((await csStudent.agent.get(`/api/files/${bankFileId}`)).status).toBe(403);

    // CS coordinator is also limited to common + own course
    expect((await csCoord.agent.get(`/api/prep/${bankLinkId}`)).status).toBe(403);
    expect((await csCoord.agent.get(`/api/files/${bankFileId}`)).status).toBe(403);

    // Banking student and Banking coordinator can access all 3
    const biList = await biStudent.agent.get('/api/prep');
    expect(biList.status).toBe(200);
    expect(biList.body.items.map((i: { id: string }) => i.id).sort()).toEqual(
      [commonId, bankLinkId, bankFileMaterialId].sort(),
    );
    expect((await biStudent.agent.get(`/api/prep/${bankLinkId}`)).status).toBe(200);
    expect((await biStudent.agent.get(`/api/files/${bankFileId}`)).status).toBe(200);
    expect((await biCoord.agent.get(`/api/files/${bankFileId}`)).status).toBe(200);

    // Officer can reassign Banking link to include Unaided CS
    const patchRes = await officer.agent
      .patch(`/api/prep/${bankLinkId}`)
      .set('x-csrf-token', officer.csrf)
      .send({
        isAllCourses: false,
        departmentIds: [uComBiId, uCsId],
      });
    expect(patchRes.status).toBe(200);
    expect((await csStudent.agent.get(`/api/prep/${bankLinkId}`)).status).toBe(200);

    // Super Admin can also switch it to All courses and delete it
    const sa = await login('sa@fake.edu');
    const saPatch = await sa.agent
      .patch(`/api/prep/${bankLinkId}`)
      .set('x-csrf-token', sa.csrf)
      .send({ isAllCourses: true });
    expect(saPatch.status).toBe(200);
    expect(saPatch.body.material.isAllCourses).toBe(true);
    expect(saPatch.body.material.departments).toEqual([]);
  });

  it('syncCuratedPrepLinks hides fake links, skips dropped links, and enforces course boundaries', async () => {
    const { db, officerId, deptIdsByCode, login } = await setupWorld();

    // Insert old fake placeholder
    await db.query(
      `INSERT INTO prep_materials (title, category, content_url, uploaded_by)
       VALUES ('Old Fake Sheet (Fake)', 'aptitude', 'https://prep.example/old-fake', $1)`,
      [officerId],
    );

    const summary = await db.withTransaction((client) =>
      syncCuratedPrepLinks(client, officerId, deptIdsByCode),
    );
    expect(summary.hiddenFakeCount).toBe(1);
    expect(summary.insertedCount).toBe(CURATED_PREP_LINKS.length);

    // Re-running is idempotent (no duplicates created)
    const secondRun = await db.withTransaction((client) =>
      syncCuratedPrepLinks(client, officerId, deptIdsByCode),
    );
    expect(secondRun.insertedCount).toBe(0);

    const csStudent = await login('cs@fake.edu');
    const aiStudent = await login('ai@fake.edu');
    const biStudent = await login('bi@fake.edu');
    const chemStudent = await login('chem@fake.edu');
    const botStudent = await login('bot@fake.edu');
    const cdfStudent = await login('cdf@fake.edu');

    const getTitles = async (student: { agent: ReturnType<typeof request.agent> }) => {
      const res = await student.agent.get('/api/prep?limit=100');
      expect(res.status).toBe(200);
      return res.body.items.map((i: { title: string }) => i.title);
    };

    const [csTitles, aiTitles, biTitles, chemTitles, botTitles, cdfTitles] = await Promise.all([
      getTitles(csStudent),
      getTitles(aiStudent),
      getTitles(biStudent),
      getTitles(chemStudent),
      getTitles(botStudent),
      getTitles(cdfStudent),
    ]);

    // Old fake material is hidden from everyone
    expect(csTitles.join(' ')).not.toMatch(/Old Fake Sheet/i);

    // Dropped links must not appear
    const allUrls = CURATED_PREP_LINKS.map((l) => l.url);
    expect(allUrls.some((u) => u.includes('owl.purdue.edu'))).toBe(false);
    expect(allUrls.some((u) => u.includes('www.gst.gov.in'))).toBe(false);
    expect(allUrls.some((u) => u.includes('icd.who.int'))).toBe(false);

    // CS gets computing links, NOT Power BI, NOT Excel, NOT Banking KYC
    expect(csTitles).toContain('Harvard CS50x — Intro to Computer Science (Full course)');
    expect(csTitles).not.toContain('Training for Power BI (Microsoft Learn)');
    expect(csTitles).not.toContain('Microsoft Excel Help & Guides (Microsoft Support)');
    expect(csTitles).not.toContain('RBI — Know Your Customer (KYC) FAQs (PDF)');

    // AI & ML gets computing + Excel + Power BI
    expect(aiTitles).toContain('Harvard CS50x — Intro to Computer Science (Full course)');
    expect(aiTitles).toContain('Microsoft Excel Help & Guides (Microsoft Support)');
    expect(aiTitles).toContain('Training for Power BI (Microsoft Learn)');

    // Banking & Insurance gets commerce + Excel + KYC + RBI financial education
    expect(biTitles).toContain('Principles of Financial Accounting (OpenStax, Textbook)');
    expect(biTitles).toContain('Microsoft Excel Help & Guides (Microsoft Support)');
    expect(biTitles).toContain('RBI — Know Your Customer (KYC) FAQs (PDF)');
    expect(biTitles).not.toContain('Harvard CS50x — Intro to Computer Science (Full course)');

    // Chemistry gets life sciences + quality control; Botany gets life sciences but NOT quality control
    expect(chemTitles).toContain('Anatomy and Physiology 2e (OpenStax, Textbook)');
    expect(chemTitles).toContain('Quality Control & Good Lab Practices (Chemistry LibreTexts, Textbook)');
    expect(botTitles).toContain('Anatomy and Physiology 2e (OpenStax, Textbook)');
    expect(botTitles).not.toContain('Quality Control & Good Lab Practices (Chemistry LibreTexts, Textbook)');

    // Costume Design & Fashion gets renamed Enclothe title + RMIT portfolio
    expect(cdfTitles).toContain('Garment Lifecycle and Fashion Shows');
    expect(cdfTitles).toContain('How to Build a Fashion Portfolio (RMIT University)');
  });

  it('orders course-specific materials before common ones, sorted by category and title across pagination', async () => {
    const { deptIdsByCode, login } = await setupWorld();
    const officer = await login('officer@fake.edu');
    const csStudent = await login('cs@fake.edu');
    const uCsId = deptIdsByCode.get('U-CS')!;

    const addLink = async (
      title: string,
      category: 'aptitude' | 'technical' | 'interview',
      isAllCourses: boolean,
    ) => {
      const res = await officer.agent
        .post('/api/prep')
        .set('x-csrf-token', officer.csrf)
        .send({
          title,
          category,
          contentUrl: `https://example.edu/${encodeURIComponent(title.toLowerCase())}`,
          isAllCourses,
          departmentIds: isAllCourses ? [] : [uCsId],
        });
      expect(res.status).toBe(201);
    };

    // Intentionally insert out of order
    await addLink('Zeta Common Interview', 'interview', true);
    await addLink('Alpha Common Aptitude', 'aptitude', true);
    await addLink('Beta Common Technical', 'technical', true);
    await addLink('Zeta Course Technical', 'technical', false);
    await addLink('Alpha Course Technical', 'technical', false);
    await addLink('Course Aptitude Pack', 'aptitude', false);
    await addLink('Course Interview Tips', 'interview', false);

    // Page 1 (limit 4) should contain all 4 course-specific items ordered by category (aptitude, technical, interview) then title
    const page1 = await csStudent.agent.get('/api/prep?page=1&limit=4');
    expect(page1.status).toBe(200);
    expect(page1.body.items.map((i: { title: string }) => i.title)).toEqual([
      'Course Aptitude Pack',
      'Alpha Course Technical',
      'Zeta Course Technical',
      'Course Interview Tips',
    ]);
    expect(page1.body.items.every((i: { isAllCourses: boolean }) => i.isAllCourses === false)).toBe(true);

    // Page 2 (limit 4) should contain all 3 common items ordered by category then title
    const page2 = await csStudent.agent.get('/api/prep?page=2&limit=4');
    expect(page2.status).toBe(200);
    expect(page2.body.items.map((i: { title: string }) => i.title)).toEqual([
      'Alpha Common Aptitude',
      'Beta Common Technical',
      'Zeta Common Interview',
    ]);
    expect(page2.body.items.every((i: { isAllCourses: boolean }) => i.isAllCourses === true)).toBe(true);

    // Category tab and search preserve the same grouping and order
    const techSearch = await csStudent.agent.get('/api/prep?category=technical&q=technical');
    expect(techSearch.status).toBe(200);
    expect(techSearch.body.items.map((i: { title: string }) => i.title)).toEqual([
      'Alpha Course Technical',
      'Zeta Course Technical',
      'Beta Common Technical',
    ]);
  });
});
