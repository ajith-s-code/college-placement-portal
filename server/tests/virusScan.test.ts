import { mkdtemp, readdir, rm } from 'node:fs/promises';
import net from 'node:net';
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

const FAKE_PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');
const EICAR_PDF = Buffer.from(
  '%PDF-1.4\nX5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*\n%%EOF\n',
  'utf8',
);

interface MockClamdHandle {
  port: number;
  close: () => Promise<void>;
}

/**
 * Minimal in-process mock of clamd's TCP zINSTREAM protocol for automated tests.
 */
async function startMockClamd(mode: 'clean' | 'detect-eicar' | 'hang'): Promise<MockClamdHandle> {
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    let commandDone = false;
    let payloadChunks: Buffer[] = [];

    const respond = (text: string) => {
      socket.write(`${text}\0`);
      socket.end();
    };

    socket.on('data', (chunk) => {
      if (mode === 'hang') {
        return; // Intentionally hang to test timeout fail-closed behaviour.
      }
      buffer = Buffer.concat([buffer, chunk]);

      if (!commandDone) {
        const nulIdx = buffer.indexOf(0);
        if (nulIdx === -1) return;
        const cmd = buffer.subarray(0, nulIdx).toString('utf8');
        buffer = buffer.subarray(nulIdx + 1);
        if (cmd !== 'zINSTREAM') {
          respond('ERROR Unknown command');
          return;
        }
        commandDone = true;
      }

      while (buffer.length >= 4) {
        const chunkLen = buffer.readUInt32BE(0);
        if (chunkLen === 0) {
          const payload = Buffer.concat(payloadChunks).toString('utf8');
          if (mode === 'detect-eicar' && payload.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE')) {
            respond('stream: Eicar-Signature FOUND');
          } else {
            respond('stream: OK');
          }
          return;
        }
        if (buffer.length < 4 + chunkLen) {
          return;
        }
        payloadChunks.push(buffer.subarray(4, 4 + chunkLen));
        buffer = buffer.subarray(4 + chunkLen);
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Could not determine mock clamd port.');
  }

  return {
    port: address.port,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

const openDbs: DbPool[] = [];
const tempDirs: string[] = [];
const openServers: MockClamdHandle[] = [];

async function setupWorld(clam: {
  enabled: boolean;
  port?: number;
  timeoutMs?: number;
}) {
  const db = await createMigratedTestDb();
  openDbs.push(db);
  const uploadDir = await mkdtemp(join(tmpdir(), 'placement-clam-'));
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
    CLAMAV_ENABLED: clam.enabled,
    CLAMAV_HOST: '127.0.0.1',
    CLAMAV_PORT: clam.port ?? 3310,
    CLAMAV_TIMEOUT_MS: clam.timeoutMs ?? 2000,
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

  const password = 'ValidFakePassword!2026';
  const pwHash = await hashPassword(password);

  const mkUser = async (email: string, role: 'admin' | 'student', deptId: number | null) =>
    (
      await db.query<{ id: string }>(
        `INSERT INTO users (name, email, password_hash, role, department_id, must_change_password, is_active, activated_at)
         VALUES ($1, $1, $2, $3::user_role, $4, FALSE, TRUE, now())
         RETURNING id::text AS id`,
        [email, pwHash, role, deptId],
      )
    ).rows[0]!.id;

  await mkUser('officer@fake.edu', 'admin', null);
  const stuId = await mkUser('stu@fake.edu', 'student', csId);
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

  return { db, uploadDir, stuId, login };
}

afterEach(async () => {
  while (openServers.length > 0) {
    await openServers.pop()!.close();
  }
  while (openDbs.length > 0) {
    await openDbs.pop()!.close();
  }
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('ClamAV upload scanning behind CLAMAV_ENABLED switch', () => {
  it('allows valid uploads when CLAMAV_ENABLED=false even without a running scanner', async () => {
    const w = await setupWorld({ enabled: false, port: 59999 });
    const stu = await w.login('stu@fake.edu');

    const res = await stu.agent
      .post('/api/student/profile/resume')
      .set('X-CSRF-Token', stu.csrf)
      .attach('file', FAKE_PDF, { filename: 'resume.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(200);
    expect((await readdir(w.uploadDir)).length).toBe(1);
  });

  it('allows clean files and blocks infected PDF and CSV uploads without saving to disk or DB', async () => {
    const clamd = await startMockClamd('detect-eicar');
    openServers.push(clamd);
    const w = await setupWorld({ enabled: true, port: clamd.port });
    const stu = await w.login('stu@fake.edu');
    const off = await w.login('officer@fake.edu');

    // Infected PDF resume -> rejected 400 malware_detected, nothing written.
    const badResume = await stu.agent
      .post('/api/student/profile/resume')
      .set('X-CSRF-Token', stu.csrf)
      .attach('file', EICAR_PDF, { filename: 'resume.pdf', contentType: 'application/pdf' });
    expect(badResume.status).toBe(400);
    expect(badResume.body.code).toBe('malware_detected');
    expect((await readdir(w.uploadDir)).length).toBe(0);
    expect(
      Number((await w.db.query<{ cnt: string }>('SELECT count(*)::text AS cnt FROM stored_files')).rows[0]!.cnt),
    ).toBe(0);

    // Infected CSV upload -> rejected 400 malware_detected.
    const badCsv = Buffer.from(
      'name,email,register_no,course_name,stream,batch_year,cgpa,arrears\nX5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*,e@fake.edu,2026CS099,B.Sc. Computer Science,unaided,2026,,0\n',
      'utf8',
    );
    const badCsvRes = await off.agent
      .post('/api/officer/students/import/preview')
      .set('X-CSRF-Token', off.csrf)
      .attach('file', badCsv, { filename: 'students.csv', contentType: 'text/csv' });
    expect(badCsvRes.status).toBe(400);
    expect(badCsvRes.body.code).toBe('malware_detected');

    // Audit log records both blocked uploads without storing raw payload.
    const blockedLogs = await w.db.query<{ cnt: string }>(
      "SELECT count(*)::text AS cnt FROM audit_log WHERE action = 'upload.malware_blocked'",
    );
    expect(Number(blockedLogs.rows[0]!.cnt)).toBe(2);

    // Clean PDF resume -> accepted and saved.
    const goodResume = await stu.agent
      .post('/api/student/profile/resume')
      .set('X-CSRF-Token', stu.csrf)
      .attach('file', FAKE_PDF, { filename: 'resume.pdf', contentType: 'application/pdf' });
    expect(goodResume.status).toBe(200);
    expect((await readdir(w.uploadDir)).length).toBe(1);
  });

  it('fails closed with 503 when scanner is unreachable or times out', async () => {
    // Allocate and immediately close a port so nothing is listening.
    const temp = await startMockClamd('clean');
    const closedPort = temp.port;
    await temp.close();

    const wDown = await setupWorld({ enabled: true, port: closedPort, timeoutMs: 1000 });
    const stuDown = await wDown.login('stu@fake.edu');
    const downRes = await stuDown.agent
      .post('/api/student/profile/resume')
      .set('X-CSRF-Token', stuDown.csrf)
      .attach('file', FAKE_PDF, { filename: 'resume.pdf', contentType: 'application/pdf' });
    expect(downRes.status).toBe(503);
    expect(downRes.body.code).toBe('virus_scanner_unavailable');
    expect((await readdir(wDown.uploadDir)).length).toBe(0);

    // Hanging scanner -> timeout -> fails closed 503.
    const hanging = await startMockClamd('hang');
    openServers.push(hanging);
    const wHang = await setupWorld({ enabled: true, port: hanging.port, timeoutMs: 250 });
    const stuHang = await wHang.login('stu@fake.edu');
    const hangRes = await stuHang.agent
      .post('/api/student/profile/resume')
      .set('X-CSRF-Token', stuHang.csrf)
      .attach('file', FAKE_PDF, { filename: 'resume.pdf', contentType: 'application/pdf' });
    expect(hangRes.status).toBe(503);
    expect(hangRes.body.code).toBe('virus_scanner_unavailable');
    expect((await readdir(wHang.uploadDir)).length).toBe(0);
  });
});
