import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { getMigrationsDir } from '../src/config/env.js';
import {
  bootstrapSuperAdmin,
  runMigrations,
  seedFakeData,
  type DbPool,
} from '../src/db/index.js';
import { createMigratedTestDb, createTestDb } from './helpers/testDb.js';

const openDbs: DbPool[] = [];

async function track(db: DbPool): Promise<DbPool> {
  openDbs.push(db);
  return db;
}

afterEach(async () => {
  while (openDbs.length > 0) {
    const db = openDbs.pop()!;
    await db.close();
  }
});

beforeAll(async () => {
  const db = await createTestDb();
  try {
    const info = await db.query<{ db_name: string; server_version: string }>(
      'SELECT current_database() AS db_name, version() AS server_version',
    );
    const row = info.rows[0]!;
    console.log(
      `[test-db] backend=${process.env.TEST_DATABASE_URL ? 'pg' : 'pglite'} database=${row.db_name} version="${row.server_version}"`,
    );
  } finally {
    await db.close();
  }
});

describe('migrations', () => {
  it('applies 001 through 020 cleanly and is idempotent on re-run', async () => {
    const db = await track(await createTestDb());
    const dir = getMigrationsDir();

    const first = await runMigrations(db, dir);
    expect(first.applied).toEqual([
      '001_initial_schema.sql',
      '002_auth_sessions_tokens.sql',
      '003_drive_final_round_and_reregister.sql',
      '004_notifications_queue.sql',
      '005_stored_files.sql',
      '006_drive_details_and_rules.sql',
      '007_notification_worker_lease.sql',
      '008_department_stream.sql',
      '009_format_notification_timestamps.sql',
      '010_email_outbox.sql',
      '011_user_last_login_at.sql',
      '012_department_name_and_staff_soft_delete.sql',
      '013_profile_and_email_change_requests.sql',
      '014_soft_deletes_and_immutable_audit.sql',
      '015_optional_cgpa_and_remove_drive_min_cgpa.sql',
      '016_company_form_tracking.sql',
      '017_prep_material_courses.sql',
      '018_drive_details_images_and_next_steps.sql',
      '019_mfa_totp.sql',
      '020_rate_limit_buckets.sql',
    ]);
    expect(first.skipped).toEqual([]);

    const second = await runMigrations(db, dir);
    expect(second.applied).toEqual([]);
    expect(second.skipped).toHaveLength(20);
  });

  it('detects checksum tampering of an already-applied migration', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'mig-test-'));
    try {
      const migPath = join(tempDir, '001_sample.sql');
      await writeFile(migPath, 'CREATE TABLE sample_t (id INT PRIMARY KEY);', 'utf8');

      const db = await track(await createTestDb());
      await runMigrations(db, tempDir);

      await writeFile(migPath, 'CREATE TABLE sample_t (id BIGINT PRIMARY KEY);', 'utf8');
      await expect(runMigrations(db, tempDir)).rejects.toThrow(/checksum mismatch/i);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('keeps database and schema_migrations atomic if recording 001 fails or a migration errors', async () => {
    const db = await track(await createTestDb());
    const dir = getMigrationsDir();

    // Ensure schema_migrations exists and force INSERT failure when recording 001
    await db.query(`
      CREATE TABLE schema_migrations (
        version    TEXT PRIMARY KEY,
        checksum   TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await db.exec!(`
      CREATE FUNCTION fail_record() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'Simulated schema_migrations write failure';
      END $$;
      CREATE TRIGGER trg_fail_record
        BEFORE INSERT ON schema_migrations
        FOR EACH ROW EXECUTE FUNCTION fail_record();
    `);

    await expect(runMigrations(db, dir)).rejects.toThrow(/simulated schema_migrations write failure/i);

    // Because 001's BEGIN/COMMIT was unwrapped into the same transaction, NO tables from 001 exist
    const tables = await db.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('departments', 'users', 'drives')",
    );
    expect(tables.rows).toEqual([]);
    const recorded = await db.query<{ version: string }>('SELECT version FROM schema_migrations');
    expect(recorded.rows).toEqual([]);

    // Remove failing trigger and verify migrations now succeed cleanly
    await db.exec!('DROP TRIGGER trg_fail_record ON schema_migrations; DROP FUNCTION fail_record();');
    const result = await runMigrations(db, dir);
    expect(result.applied).toHaveLength(20);
  });

  it('revokes existing Officer and Super Admin sessions during migration 019 while keeping student and coordinator sessions active', async () => {
    const db = await track(await createTestDb());
    const dir = getMigrationsDir();
    const { readdir, cp } = await import('node:fs/promises');
    const tempDir = await mkdtemp(join(tmpdir(), 'mig019-test-'));
    try {
      const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
      for (const f of files.filter((x) => !x.startsWith('019_') && !x.startsWith('020_'))) {
        await cp(join(dir, f), join(tempDir, f));
      }
      await runMigrations(db, tempDir);

      const deptId = (
        await db.query<{ id: number }>(
          "INSERT INTO departments (code, name, stream) VALUES ('U-CS', 'B.Sc. Computer Science (Unaided)', 'unaided') RETURNING id",
        )
      ).rows[0]!.id;

      const mkUser = async (email: string, role: string, dId: number | null) =>
        (
          await db.query<{ id: string }>(
            `INSERT INTO users (name, email, password_hash, role, department_id, must_change_password, is_active, activated_at)
             VALUES ($1, $1, 'hash', $2::user_role, $3, FALSE, TRUE, now())
             RETURNING id::text AS id`,
            [email, role, dId],
          )
        ).rows[0]!.id;

      const saId = await mkUser('sa019@fake.edu', 'super_admin', null);
      const offId = await mkUser('off019@fake.edu', 'admin', null);
      const coordId = await mkUser('coord019@fake.edu', 'coordinator', deptId);
      const stuId = await mkUser('stu019@fake.edu', 'student', deptId);

      for (const [id, uId] of [
        ['s-sa', saId],
        ['s-off', offId],
        ['s-coord', coordId],
        ['s-stu', stuId],
      ] as const) {
        await db.query(
          "INSERT INTO sessions (id, user_id, csrf_token, expires_at) VALUES ($1, $2, 'csrf', now() + interval '1 day')",
          [id, uId],
        );
      }

      await cp(join(dir, '019_mfa_totp.sql'), join(tempDir, '019_mfa_totp.sql'));
      await runMigrations(db, tempDir);

      const rows = await db.query<{ id: string; revoked: boolean }>(
        'SELECT id, (revoked_at IS NOT NULL) AS revoked FROM sessions ORDER BY id ASC',
      );
      const map = new Map(rows.rows.map((r) => [r.id, r.revoked]));
      expect(map.get('s-sa')).toBe(true);
      expect(map.get('s-off')).toBe(true);
      expect(map.get('s-coord')).toBe(false);
      expect(map.get('s-stu')).toBe(false);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('enforces append-only audit_log and (lower(course name), stream) uniqueness on active departments', async () => {
    const db = await track(await createMigratedTestDb());

    // audit_log is immutable at the database level
    const inserted = await db.query<{ id: string }>(
      "INSERT INTO audit_log (action, details) VALUES ('test.event', '{}'::jsonb) RETURNING id::text AS id",
    );
    await expect(
      db.query("UPDATE audit_log SET action = 'tampered' WHERE id = $1", [inserted.rows[0]!.id]),
    ).rejects.toThrow(/append-only/i);
    await expect(
      db.query('DELETE FROM audit_log WHERE id = $1', [inserted.rows[0]!.id]),
    ).rejects.toThrow(/append-only/i);

    // Same course name allowed across Aided & Unaided, blocked within same stream regardless of department_name
    const d1 = (
      await db.query<{ id: number }>(
        "INSERT INTO departments (code, department_name, name, stream) VALUES ('A-CS1', 'Dept One', 'B.Sc. Computer Science', 'aided') RETURNING id",
      )
    ).rows[0]!.id;
    await db.query(
      "INSERT INTO departments (code, department_name, name, stream) VALUES ('U-CS1', 'Dept One', 'B.Sc. Computer Science', 'unaided')",
    );
    await expect(
      db.query(
        "INSERT INTO departments (code, department_name, name, stream) VALUES ('A-CS2', 'Different Dept', 'b.sc. computer science (Aided)', 'aided')",
      ),
    ).rejects.toThrow();

    // Soft-deleting frees (course name, stream) for reuse
    await db.query('UPDATE departments SET deleted_at = now() WHERE id = $1', [d1]);
    await db.query(
      "INSERT INTO departments (code, department_name, name, stream) VALUES ('A-CS3', 'Dept Two', 'B.Sc. Computer Science', 'aided')",
    );
  });

  it('formats already-saved raw timestamps inside notifications.message to India time via migration 009', async () => {
    const db = await track(await createMigratedTestDb());
    const deptId = (
      await db.query<{ id: number }>(
        "INSERT INTO departments (code, name, stream) VALUES ('TEST', 'Test Course', 'unaided') RETURNING id",
      )
    ).rows[0]!.id;
    const userId = (
      await db.query<{ id: string }>(
        `INSERT INTO users (name, email, password_hash, role, department_id, must_change_password, is_active, activated_at)
         VALUES ('Alert User', 'alert@fake.edu', 'hash', 'student', $1, FALSE, TRUE, now())
         RETURNING id::text AS id`,
        [deptId],
      )
    ).rows[0]!.id;

    // Seed rows shaped like pre-009 saved alerts
    const inserted = await db.query<{ id: string }>(
      `INSERT INTO notifications (user_id, subject, message, email_status)
       VALUES
         ($1, 'S1', 'Closes on 2027-02-05 04:00:00+05:30.', 'sent'),
         ($1, 'S2', 'Closes on 2027-02-05T11:30:00.000Z.', 'pending'),
         ($1, 'S3', 'Closes on 2027-09-11 18:35:00+00.', 'sent'),
         ($1, 'S4', 'Closes on 2027-09-12 06:30:00+00.', 'sent'),
         ($1, 'S5', 'Status changed from registered to shortlisted.', 'sent')
       RETURNING id::text AS id`,
      [userId],
    );
    expect(inserted.rows).toHaveLength(5);

    const migSql = await readFile(join(getMigrationsDir(), '009_format_notification_timestamps.sql'), 'utf8');
    await db.exec!(migSql);

    const after = await db.query<{ subject: string; message: string; email_status: string }>(
      'SELECT subject, message, email_status::text AS email_status FROM notifications ORDER BY subject ASC',
    );
    expect(after.rows).toEqual([
      { subject: 'S1', message: 'Closes on 5 Feb 2027, 4:00 am.', email_status: 'sent' },
      { subject: 'S2', message: 'Closes on 5 Feb 2027, 5:00 pm.', email_status: 'pending' },
      { subject: 'S3', message: 'Closes on 12 Sep 2027, 12:05 am.', email_status: 'sent' },
      { subject: 'S4', message: 'Closes on 12 Sep 2027, 12:00 pm.', email_status: 'sent' },
      { subject: 'S5', message: 'Status changed from registered to shortlisted.', email_status: 'sent' },
    ]);
  });

  it('rolls back cleanly if a migration fails midway', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'mig-fail-'));
    try {
      await writeFile(
        join(tempDir, '001_bad.sql'),
        'BEGIN;\nCREATE TABLE should_rollback (id INT PRIMARY KEY);\nSELECT 1 / 0;\nCOMMIT;\n',
        'utf8',
      );

      const db = await track(await createTestDb());
      await expect(runMigrations(db, tempDir)).rejects.toThrow();

      const tables = await db.query<{ tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = 'should_rollback'",
      );
      expect(tables.rows).toEqual([]);
      const recorded = await db.query<{ version: string }>('SELECT version FROM schema_migrations');
      expect(recorded.rows).toEqual([]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('keeps 001_initial_schema.sql byte-identical to placement_portal_schema.sql', async () => {
    const source = await readFile(join(getMigrationsDir(), '..', 'placement_portal_schema.sql'), 'utf8');
    const mig001 = await readFile(join(getMigrationsDir(), '001_initial_schema.sql'), 'utf8');
    expect(mig001).toBe(source);
  });
});

describe('schema constraints, views, and triggers', () => {
  it('enforces one active coordinator per department and department requirement by role', async () => {
    const db = await track(await createMigratedTestDb());
    const dept = await db.query<{ id: number }>(
      "INSERT INTO departments (code, name) VALUES ('CSE', 'Computer Science') RETURNING id",
    );
    const deptId = dept.rows[0]!.id;

    // Student without department must fail CHECK constraint
    await expect(
      db.query(
        `INSERT INTO users (name, email, password_hash, role, department_id)
         VALUES ('Bad Student', 'bad@example.edu', 'hash', 'student', NULL)`,
      ),
    ).rejects.toThrow();

    // Admin with department must fail CHECK constraint
    await expect(
      db.query(
        `INSERT INTO users (name, email, password_hash, role, department_id)
         VALUES ('Bad Officer', 'bad.off@example.edu', 'hash', 'admin', $1)`,
        [deptId],
      ),
    ).rejects.toThrow();

    // First active coordinator succeeds
    await db.query(
      `INSERT INTO users (name, email, password_hash, role, department_id, is_active)
       VALUES ('Coord One', 'c1@example.edu', 'hash', 'coordinator', $1, TRUE)`,
      [deptId],
    );

    // Second active coordinator for same department fails
    await expect(
      db.query(
        `INSERT INTO users (name, email, password_hash, role, department_id, is_active)
         VALUES ('Coord Two', 'c2@example.edu', 'hash', 'coordinator', $1, TRUE)`,
        [deptId],
      ),
    ).rejects.toThrow();

    // Inactive coordinator for same department succeeds
    await db.query(
      `INSERT INTO users (name, email, password_hash, role, department_id, is_active)
       VALUES ('Coord Inactive', 'c3@example.edu', 'hash', 'coordinator', $1, FALSE)`,
      [deptId],
    );
  });

  it('enforces at most one final round per drive and requires it to be the highest-numbered round', async () => {
    const db = await track(await createMigratedTestDb());
    const officer = await db.query<{ id: string }>(
      `INSERT INTO users (name, email, password_hash, role, activated_at)
       VALUES ('Officer', 'off@example.edu', 'hash', 'admin', now())
       RETURNING id::text AS id`,
    );
    const company = await db.query<{ id: string }>(
      `INSERT INTO companies (name) VALUES ('Acme Fake') RETURNING id::text AS id`,
    );
    const drive = await db.query<{ id: string }>(
      `INSERT INTO drives (company_id, title, location, package_details, drive_date, deadline, status, created_by)
       VALUES ($1, 'SDE', 'Bengaluru', '8 LPA', CURRENT_DATE + 10, now() + interval '5 days', 'draft', $2)
       RETURNING id::text AS id`,
      [company.rows[0]!.id, officer.rows[0]!.id],
    );
    const driveId = drive.rows[0]!.id;

    // Non-final rounds may exist before any final round is marked
    await db.query(
      `INSERT INTO drive_rounds (drive_id, round_no, name, is_final)
       VALUES ($1, 1, 'Aptitude', FALSE), ($1, 2, 'HR Final', TRUE)`,
      [driveId],
    );

    // Second final round fails unique index
    await expect(
      db.query(
        `INSERT INTO drive_rounds (drive_id, round_no, name, is_final)
         VALUES ($1, 3, 'Extra Final', TRUE)`,
        [driveId],
      ),
    ).rejects.toThrow();

    // Adding a higher-numbered non-final round after final round fails deferred constraint trigger
    await expect(
      db.query(
        `INSERT INTO drive_rounds (drive_id, round_no, name, is_final)
         VALUES ($1, 3, 'Late Non-Final', FALSE)`,
        [driveId],
      ),
    ).rejects.toThrow(/highest-numbered round/i);

    // Moving final flag to a newly added round 3 inside ONE transaction succeeds
    await db.withTransaction(async (client) => {
      await client.query(
        'UPDATE drive_rounds SET is_final = FALSE WHERE drive_id = $1 AND round_no = 2',
        [driveId],
      );
      await client.query(
        `INSERT INTO drive_rounds (drive_id, round_no, name, is_final)
         VALUES ($1, 3, 'Final Panel', TRUE)`,
        [driveId],
      );
    });
  });

  it('allows withdrawal only from registered before deadline, protects withdrawn rows, and blocks results for withdrawn', async () => {
    const db = await track(await createMigratedTestDb());
    const cse = (
      await db.query<{ id: number }>(
        "INSERT INTO departments (code, name) VALUES ('CSE', 'CSE') RETURNING id",
      )
    ).rows[0]!.id;
    const officerId = (
      await db.query<{ id: string }>(
        `INSERT INTO users (name, email, password_hash, role, activated_at)
         VALUES ('Officer', 'off2@example.edu', 'hash', 'admin', now())
         RETURNING id::text AS id`,
      )
    ).rows[0]!.id;
    const studentId = (
      await db.query<{ id: string }>(
        `INSERT INTO users (name, email, password_hash, role, department_id, activated_at)
         VALUES ('Student', 'stu2@example.edu', 'hash', 'student', $1, now())
         RETURNING id::text AS id`,
        [cse],
      )
    ).rows[0]!.id;
    await db.query(
      `INSERT INTO student_profiles (user_id, register_no, batch_year, cgpa, arrears)
       VALUES ($1, 'S_WD', 2026, 8.0, 0)`,
      [studentId],
    );
    const compId = (
      await db.query<{ id: string }>(
        "INSERT INTO companies (name) VALUES ('Guard Co') RETURNING id::text AS id",
      )
    ).rows[0]!.id;
    const driveId = (
      await db.query<{ id: string }>(
        `INSERT INTO drives (company_id, title, drive_date, deadline, status, created_by)
         VALUES ($1, 'Analyst', CURRENT_DATE + 5, now() + interval '5 days', 'published', $2)
         RETURNING id::text AS id`,
        [compId, officerId],
      )
    ).rows[0]!.id;
    await db.query('INSERT INTO drive_departments (drive_id, department_id) VALUES ($1, $2)', [
      driveId,
      cse,
    ]);
    await db.query('INSERT INTO drive_batches (drive_id, batch_year) VALUES ($1, 2026)', [driveId]);
    const roundId = (
      await db.query<{ id: string }>(
        "INSERT INTO drive_rounds (drive_id, round_no, name, is_final) VALUES ($1, 1, 'R1', FALSE) RETURNING id::text AS id",
        [driveId],
      )
    ).rows[0]!.id;

    const appId = (
      await db.query<{ id: string }>(
        'INSERT INTO applications (drive_id, student_id) VALUES ($1, $2) RETURNING id::text AS id',
        [driveId, studentId],
      )
    ).rows[0]!.id;

    // Cannot withdraw from shortlisted (only from registered)
    await db.query("UPDATE applications SET status = 'shortlisted' WHERE id = $1", [appId]);
    await expect(
      db.query("UPDATE applications SET status = 'withdrawn' WHERE id = $1", [appId]),
    ).rejects.toThrow(/only registered applications can be withdrawn/i);

    // Move back to registered -> withdraw works before deadline
    await db.query("UPDATE applications SET status = 'registered' WHERE id = $1", [appId]);
    await db.query("UPDATE applications SET status = 'withdrawn' WHERE id = $1", [appId]);

    // Withdrawn cannot be overwritten to shortlisted/selected/rejected
    for (const nextStatus of ['shortlisted', 'selected', 'rejected']) {
      await expect(
        db.query('UPDATE applications SET status = $2::app_status WHERE id = $1', [
          appId,
          nextStatus,
        ]),
      ).rejects.toThrow(/withdrawn application cannot be overwritten/i);
    }

    // round_results trigger blocks saving results for withdrawn applications
    await expect(
      db.query(
        `INSERT INTO round_results (round_id, application_id, drive_id, outcome, uploaded_by)
         VALUES ($1, $2, $3, 'cleared', $4)`,
        [roundId, appId, driveId, officerId],
      ),
    ).rejects.toThrow(/withdrawn application/i);
  });

  it('requires https:// for external prep material links', async () => {
    const db = await track(await createMigratedTestDb());
    const officerId = (
      await db.query<{ id: string }>(
        `INSERT INTO users (name, email, password_hash, role, activated_at)
         VALUES ('Officer', 'off3@example.edu', 'hash', 'admin', now())
         RETURNING id::text AS id`,
      )
    ).rows[0]!.id;

    // http:// and javascript: rejected
    for (const badUrl of ['http://example.com/guide', 'javascript:alert(1)', '/local/path']) {
      await expect(
        db.query(
          `INSERT INTO prep_materials (title, category, content_url, uploaded_by)
           VALUES ('Bad Prep', 'aptitude', $1, $2)`,
          [badUrl, officerId],
        ),
      ).rejects.toThrow();
    }

    // https:// succeeds
    await db.query(
      `INSERT INTO prep_materials (title, category, content_url, uploaded_by)
       VALUES ('Good Prep', 'aptitude', 'https://example.edu/guide.pdf', $1)`,
      [officerId],
    );
  });

  it('enforces eligible_drives view and INSERT / withdraw / re-register UPDATE triggers', async () => {
    const db = await track(await createMigratedTestDb());

    const cse = (
      await db.query<{ id: number }>(
        "INSERT INTO departments (code, name) VALUES ('CSE', 'CSE') RETURNING id",
      )
    ).rows[0]!.id;
    const mech = (
      await db.query<{ id: number }>(
        "INSERT INTO departments (code, name) VALUES ('MECH', 'MECH') RETURNING id",
      )
    ).rows[0]!.id;

    const officerId = (
      await db.query<{ id: string }>(
        `INSERT INTO users (name, email, password_hash, role, activated_at)
         VALUES ('Officer', 'officer@example.edu', 'hash', 'admin', now())
         RETURNING id::text AS id`,
      )
    ).rows[0]!.id;

    const mkStudent = async (reg: string, deptId: number, batch: number, cgpa: number | null, arrears: number) => {
      const uid = (
        await db.query<{ id: string }>(
          `INSERT INTO users (name, email, password_hash, role, department_id, activated_at)
           VALUES ($1, $2, 'hash', 'student', $3, now())
           RETURNING id::text AS id`,
          [reg, `${reg.toLowerCase()}@example.edu`, deptId],
        )
      ).rows[0]!.id;
      await db.query(
        `INSERT INTO student_profiles (user_id, register_no, batch_year, cgpa, arrears)
         VALUES ($1, $2, $3, $4, $5)`,
        [uid, reg, batch, cgpa, arrears],
      );
      return uid;
    };

    const eligibleId = await mkStudent('S_OK', cse, 2026, 8.2, 0);
    const lowCgpaId = await mkStudent('S_LOW', cse, 2026, 6.5, 0);
    const nullCgpaId = await mkStudent('S_NULL', cse, 2026, null, 0);
    const arrearId = await mkStudent('S_ARR', cse, 2026, 8.5, 1);
    const wrongDeptId = await mkStudent('S_DEPT', mech, 2026, 9.0, 0);
    const wrongBatchId = await mkStudent('S_BATCH', cse, 2027, 9.0, 0);

    const companyId = (
      await db.query<{ id: string }>(
        "INSERT INTO companies (name) VALUES ('Zeta Fake') RETURNING id::text AS id",
      )
    ).rows[0]!.id;

    // Even if a legacy row has min_cgpa = 7.0, eligible_drives ignores CGPA completely
    const driveId = (
      await db.query<{ id: string }>(
        `INSERT INTO drives (
           company_id, title, drive_date, deadline, min_cgpa, max_arrears, status, created_by
         )
         VALUES ($1, 'Engineer', CURRENT_DATE + 10, now() + interval '5 days', 7.0, 0, 'published', $2)
         RETURNING id::text AS id`,
        [companyId, officerId],
      )
    ).rows[0]!.id;

    await db.query('INSERT INTO drive_departments (drive_id, department_id) VALUES ($1, $2)', [
      driveId,
      cse,
    ]);
    await db.query('INSERT INTO drive_batches (drive_id, batch_year) VALUES ($1, 2026)', [driveId]);

    // eligible_drives includes S_OK, S_LOW, and S_NULL (CGPA is never used to filter)
    const elig = await db.query<{ student_id: string }>(
      'SELECT student_id::text AS student_id FROM eligible_drives WHERE drive_id = $1',
      [driveId],
    );
    expect(new Set(elig.rows.map((r) => r.student_id))).toEqual(
      new Set([eligibleId, lowCgpaId, nullCgpaId]),
    );

    // Ineligible students (arrears / wrong dept / wrong batch) still fail INSERT trigger
    for (const badId of [arrearId, wrongDeptId, wrongBatchId]) {
      await expect(
        db.query('INSERT INTO applications (drive_id, student_id) VALUES ($1, $2)', [
          driveId,
          badId,
        ]),
      ).rejects.toThrow(/not eligible or registration is closed/i);
    }

    // Eligible student registers successfully
    const appId = (
      await db.query<{ id: string }>(
        'INSERT INTO applications (drive_id, student_id) VALUES ($1, $2) RETURNING id::text AS id',
        [driveId, eligibleId],
      )
    ).rows[0]!.id;

    // Duplicate registration fails UNIQUE constraint
    await expect(
      db.query('INSERT INTO applications (drive_id, student_id) VALUES ($1, $2)', [
        driveId,
        eligibleId,
      ]),
    ).rejects.toThrow();

    // Withdraw before deadline succeeds
    await db.query("UPDATE applications SET status = 'withdrawn' WHERE id = $1", [appId]);

    // Re-register before deadline succeeds (updates existing row)
    await db.query("UPDATE applications SET status = 'registered' WHERE id = $1", [appId]);

    // Withdraw again while open, then make student ineligible -> re-register MUST fail!
    await db.query("UPDATE applications SET status = 'withdrawn' WHERE id = $1", [appId]);
    await db.query('UPDATE student_profiles SET arrears = 2 WHERE user_id = $1', [eligibleId]);

    await expect(
      db.query("UPDATE applications SET status = 'registered' WHERE id = $1", [appId]),
    ).rejects.toThrow(/not eligible or registration is closed/i);

    // Restore eligibility, close deadline -> both withdraw and re-register fail!
    await db.query('UPDATE student_profiles SET arrears = 0 WHERE user_id = $1', [eligibleId]);
    await db.query("UPDATE drives SET deadline = now() - interval '1 hour' WHERE id = $1", [
      driveId,
    ]);

    await expect(
      db.query("UPDATE applications SET status = 'registered' WHERE id = $1", [appId]),
    ).rejects.toThrow(/not eligible or registration is closed/i);

    // Insert for a new student after deadline also fails
    const lateStudentId = await mkStudent('S_LATE', cse, 2026, 9.5, 0);
    await expect(
      db.query('INSERT INTO applications (drive_id, student_id) VALUES ($1, $2)', [
        driveId,
        lateStudentId,
      ]),
    ).rejects.toThrow(/not eligible or registration is closed/i);

    // Force-test withdrawal after deadline on another open->closed row
    await db.query("UPDATE drives SET deadline = now() + interval '1 hour' WHERE id = $1", [
      driveId,
    ]);
    const app2 = (
      await db.query<{ id: string }>(
        'INSERT INTO applications (drive_id, student_id) VALUES ($1, $2) RETURNING id::text AS id',
        [driveId, lateStudentId],
      )
    ).rows[0]!.id;
    await db.query("UPDATE drives SET deadline = now() - interval '1 minute' WHERE id = $1", [
      driveId,
    ]);
    await expect(
      db.query("UPDATE applications SET status = 'withdrawn' WHERE id = $1", [app2]),
    ).rejects.toThrow(/withdrawal deadline has passed/i);
  });

  it('prevents cross-drive round_results via composite foreign keys and deduplicates notifications', async () => {
    const db = await track(await createMigratedTestDb());
    const cse = (
      await db.query<{ id: number }>(
        "INSERT INTO departments (code, name) VALUES ('CSE', 'CSE') RETURNING id",
      )
    ).rows[0]!.id;
    const officerId = (
      await db.query<{ id: string }>(
        `INSERT INTO users (name, email, password_hash, role, activated_at)
         VALUES ('Officer', 'off@example.edu', 'hash', 'admin', now())
         RETURNING id::text AS id`,
      )
    ).rows[0]!.id;
    const studentId = (
      await db.query<{ id: string }>(
        `INSERT INTO users (name, email, password_hash, role, department_id, activated_at)
         VALUES ('Stu', 'stu@example.edu', 'hash', 'student', $1, now())
         RETURNING id::text AS id`,
        [cse],
      )
    ).rows[0]!.id;
    await db.query(
      `INSERT INTO student_profiles (user_id, register_no, batch_year, cgpa, arrears)
       VALUES ($1, 'R1', 2026, 8.0, 0)`,
      [studentId],
    );

    const compId = (
      await db.query<{ id: string }>(
        "INSERT INTO companies (name) VALUES ('Cross Co') RETURNING id::text AS id",
      )
    ).rows[0]!.id;

    const d1 = (
      await db.query<{ id: string }>(
        `INSERT INTO drives (company_id, title, drive_date, deadline, status, created_by)
         VALUES ($1, 'D1', CURRENT_DATE + 5, now() + interval '5 days', 'published', $2)
         RETURNING id::text AS id`,
        [compId, officerId],
      )
    ).rows[0]!.id;
    const d2 = (
      await db.query<{ id: string }>(
        `INSERT INTO drives (company_id, title, drive_date, deadline, status, created_by)
         VALUES ($1, 'D2', CURRENT_DATE + 5, now() + interval '5 days', 'published', $2)
         RETURNING id::text AS id`,
        [compId, officerId],
      )
    ).rows[0]!.id;

    for (const d of [d1, d2]) {
      await db.query('INSERT INTO drive_departments (drive_id, department_id) VALUES ($1, $2)', [
        d,
        cse,
      ]);
      await db.query('INSERT INTO drive_batches (drive_id, batch_year) VALUES ($1, 2026)', [d]);
    }

    const appD1 = (
      await db.query<{ id: string }>(
        'INSERT INTO applications (drive_id, student_id) VALUES ($1, $2) RETURNING id::text AS id',
        [d1, studentId],
      )
    ).rows[0]!.id;
    const roundD2 = (
      await db.query<{ id: string }>(
        "INSERT INTO drive_rounds (drive_id, round_no, name, is_final) VALUES ($1, 1, 'R1', TRUE) RETURNING id::text AS id",
        [d2],
      )
    ).rows[0]!.id;

    // Cross-drive result must fail FK constraint
    await expect(
      db.query(
        `INSERT INTO round_results (round_id, application_id, drive_id, outcome, uploaded_by)
         VALUES ($1, $2, $3, 'cleared', $4)`,
        [roundD2, appD1, d1, officerId],
      ),
    ).rejects.toThrow();

    // Notifications deduplicate on (user_id, event_key)
    await db.query(
      `INSERT INTO notifications (user_id, drive_id, subject, message, event_key)
       VALUES ($1, $2, 'New Drive', 'Body', 'drive_published:1')`,
      [studentId, d1],
    );
    await expect(
      db.query(
        `INSERT INTO notifications (user_id, drive_id, subject, message, event_key)
         VALUES ($1, $2, 'New Drive', 'Body', 'drive_published:1')`,
        [studentId, d1],
      ),
    ).rejects.toThrow();
  });
});

describe('bootstrap and fake seed data', () => {
  it('bootstraps initial super_admin idempotently and logs audit entry', async () => {
    const db = await track(await createMigratedTestDb());

    const first = await bootstrapSuperAdmin(db, {
      name: 'Campus Admin',
      email: 'Admin@Example.EDU',
      password: 'VeryStrong!FakePassword123',
    });
    expect(first.created).toBe(true);
    expect(first.email).toBe('admin@example.edu');

    const second = await bootstrapSuperAdmin(db, {
      name: 'Campus Admin',
      email: 'admin@example.edu',
      password: 'VeryStrong!FakePassword123',
    });
    expect(second.created).toBe(false);
    expect(second.userId).toBe(first.userId);

    const userRow = await db.query<{ password_hash: string; activated_at: string | null }>(
      'SELECT password_hash, activated_at::text AS activated_at FROM users WHERE id = $1',
      [first.userId],
    );
    expect(userRow.rows[0]!.password_hash).toMatch(/^\$argon2id\$/);
    expect(userRow.rows[0]!.activated_at).not.toBeNull();

    const audit = await db.query<{ action: string }>(
      'SELECT action FROM audit_log WHERE actor_id = $1',
      [first.userId],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]!.action).toBe('super_admin.bootstrapped');
  });

  it('seeds 25 UG courses (8 aided, 17 unaided) and fake campus data idempotently', async () => {
    const db = await track(await createMigratedTestDb());

    const testPasswords = {
      superAdmin: 'FakeTestSuperAdmin!2026',
      officer: 'FakeTestOfficer!2026',
      coordinator: 'FakeTestCoordinator!2026',
      student: 'FakeTestStudent!2026',
    };
    const run1 = await seedFakeData(db, testPasswords);
    expect(run1.departments).toBe(25);
    expect(run1.students).toBe(54); // 2 per course (50) + 4 showcase students
    expect(run1.companies).toBe(7);
    expect(run1.drives).toBe(7);
    expect(run1.applications).toBe(9);
    expect(run1.prepMaterials).toBe(48);

    // Second run creates zero duplicates
    const run2 = await seedFakeData(db, testPasswords);
    expect(run2).toEqual(run1);

    // Verify Aided (8) and Unaided (17) counts and separate CS courses
    const streams = await db.query<{ stream: string; count: string }>(
      'SELECT stream::text AS stream, count(*)::text AS count FROM departments GROUP BY stream ORDER BY stream',
    );
    expect(streams.rows).toEqual([
      { stream: 'aided', count: '8' },
      { stream: 'unaided', count: '17' },
    ]);

    const csCourses = await db.query<{ code: string; name: string; stream: string }>(
      "SELECT code, name, stream::text AS stream FROM departments WHERE code IN ('A-CS', 'U-CS') ORDER BY code",
    );
    expect(csCourses.rows).toEqual([
      { code: 'A-CS', name: 'B.Sc. Computer Science (Aided)', stream: 'aided' },
      { code: 'U-CS', name: 'B.Sc. Computer Science (Unaided)', stream: 'unaided' },
    ]);

    // Verify demo student and demo coordinator belong to Unaided B.Sc. Computer Science
    const demoCoord = await db.query<{ code: string }>(
      `SELECT d.code FROM users u JOIN departments d ON d.id = u.department_id
       WHERE lower(u.email) = 'coord.ucs@campus-fake.edu'`,
    );
    expect(demoCoord.rows[0]?.code).toBe('U-CS');

    // Verify closed drive results reflect the exact status rules
    const statuses = await db.query<{ register_no: string; status: string }>(
      `SELECT sp.register_no, a.status::text AS status
       FROM applications a
       JOIN drives d ON d.id = a.drive_id
       JOIN student_profiles sp ON sp.user_id = a.student_id
       WHERE d.title = 'Cloud Support Associate'
       ORDER BY sp.register_no`,
    );
    expect(statuses.rows).toEqual([
      { register_no: '2026ACS101', status: 'shortlisted' },
      { register_no: '2026UCS101', status: 'selected' },
      { register_no: '2026UCS102', status: 'rejected' },
    ]);

    // Verify optional location and package_details columns are populated
    const driveDetails = await db.query<{ location: string | null; package_details: string | null }>(
      "SELECT location, package_details FROM drives WHERE title = 'Associate Software Developer'",
    );
    expect(driveDetails.rows[0]).toEqual({
      location: 'Bengaluru (Hybrid)',
      package_details: '5.5 LPA',
    });
  });
});
