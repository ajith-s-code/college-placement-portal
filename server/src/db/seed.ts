import { hashPassword } from './bootstrap.js';
import { syncCuratedPrepLinks } from './prepLinks.js';
import type { DbClient, DbPool } from './types.js';

export type DepartmentStream = 'aided' | 'unaided';

export interface SeedDepartment {
  code: string;
  name: string;
  stream: DepartmentStream;
}

// 25 UG courses treated as departments (8 Aided + 17 Unaided).
// The two B.Sc. Computer Science courses remain separate with distinct codes and names.
export const FAKE_DEPARTMENTS: ReadonlyArray<SeedDepartment> = [
  // Aided UG (8)
  { code: 'A-ENG', name: 'BA English Literature', stream: 'aided' },
  { code: 'A-MATH', name: 'B.Sc. Mathematics', stream: 'aided' },
  { code: 'A-PHYS', name: 'B.Sc. Physics', stream: 'aided' },
  { code: 'A-CHEM', name: 'B.Sc. Chemistry', stream: 'aided' },
  { code: 'A-BOT', name: 'B.Sc. Botany', stream: 'aided' },
  { code: 'A-ZOO', name: 'B.Sc. Zoology', stream: 'aided' },
  { code: 'A-BIOC', name: 'B.Sc. Biochemistry', stream: 'aided' },
  { code: 'A-CS', name: 'B.Sc. Computer Science (Aided)', stream: 'aided' },

  // Unaided UG (17)
  { code: 'U-PSY', name: 'B.Sc. Psychology', stream: 'unaided' },
  { code: 'U-BIOT', name: 'B.Sc. Biotechnology', stream: 'unaided' },
  { code: 'U-CS', name: 'B.Sc. Computer Science (Unaided)', stream: 'unaided' },
  { code: 'U-BCA', name: 'BCA', stream: 'unaided' },
  { code: 'U-CT', name: 'B.Sc. Computer Technology', stream: 'unaided' },
  { code: 'U-IT', name: 'B.Sc. Information Technology', stream: 'unaided' },
  { code: 'U-CSDA', name: 'B.Sc. CS with Data Analytics', stream: 'unaided' },
  { code: 'U-AIML', name: 'B.Sc. Artificial Intelligence & Machine Learning', stream: 'unaided' },
  { code: 'U-CDF', name: 'B.Sc. Costume Design & Fashion', stream: 'unaided' },
  { code: 'U-COM', name: 'B.Com.', stream: 'unaided' },
  { code: 'U-COMCA', name: 'B.Com. Computer Applications', stream: 'unaided' },
  { code: 'U-COMPA', name: 'B.Com. Professional Accounting', stream: 'unaided' },
  { code: 'U-COMBA', name: 'B.Com. Business Analytics', stream: 'unaided' },
  { code: 'U-COMBI', name: 'B.Com. Banking & Insurance', stream: 'unaided' },
  { code: 'U-COMAF', name: 'B.Com. Accounting & Finance', stream: 'unaided' },
  { code: 'U-COMIT', name: 'B.Com. Information Technology', stream: 'unaided' },
  { code: 'U-BBACA', name: 'BBA CA', stream: 'unaided' },
];

const FIRST_NAMES = [
  'Aarav', 'Ananya', 'Arjun', 'Divya', 'Karthik', 'Kavya',
  'Meera', 'Nikhil', 'Priya', 'Rahul', 'Riya', 'Rohan',
  'Sanjay', 'Sneha', 'Vikram', 'Zara',
];

const LAST_NAMES = [
  'Nair', 'Menon', 'Iyer', 'Rao', 'Sharma', 'Patel',
  'Reddy', 'Krishnan', 'Verma', 'Das',
];

export interface SeedPasswords {
  superAdmin: string;
  officer: string;
  coordinator: string;
  student: string;
}

export interface SeedSummary {
  departments: number;
  users: number;
  students: number;
  companies: number;
  drives: number;
  applications: number;
  prepMaterials: number;
}

async function ensureUser(
  client: DbClient,
  params: {
    name: string;
    email: string;
    passwordHash: string;
    role: 'super_admin' | 'admin' | 'coordinator' | 'student';
    departmentId: number | null;
    mustChangePassword: boolean;
  },
): Promise<string> {
  const email = params.email.toLowerCase();
  const existing = await client.query<{ id: string }>(
    'SELECT id::text AS id FROM users WHERE lower(email) = $1',
    [email],
  );
  if (existing.rows[0]) {
    return existing.rows[0].id;
  }
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO users (
       name, email, password_hash, role, department_id,
       must_change_password, is_active, activated_at
     )
     VALUES ($1, $2, $3, $4::user_role, $5, $6, TRUE, now())
     RETURNING id::text AS id`,
    [
      params.name,
      email,
      params.passwordHash,
      params.role,
      params.departmentId,
      params.mustChangePassword,
    ],
  );
  return inserted.rows[0]!.id;
}

async function ensureCompany(
  client: DbClient,
  name: string,
  website: string,
): Promise<string> {
  const existing = await client.query<{ id: string }>(
    'SELECT id::text AS id FROM companies WHERE name = $1',
    [name],
  );
  if (existing.rows[0]) {
    return existing.rows[0].id;
  }
  const inserted = await client.query<{ id: string }>(
    'INSERT INTO companies (name, website) VALUES ($1, $2) RETURNING id::text AS id',
    [name, website],
  );
  return inserted.rows[0]!.id;
}

async function ensureDrive(
  client: DbClient,
  params: {
    companyId: string;
    title: string;
    description: string;
    location: string;
    packageDetails: string;
    driveEmail: string;
    driveDateOffsetDays: number;
    deadlineOffsetDays: number;
    maxArrears: number | null;
    registrationType?: 'in_portal' | 'company_form';
    registrationUrl?: string | null;
    status: 'draft' | 'published' | 'closed' | 'cancelled';
    createdBy: string;
    deptIds: number[];
    batches: number[];
    rounds: ReadonlyArray<{ roundNo: number; name: string; isFinal: boolean }>;
  },
): Promise<string> {
  const existing = await client.query<{ id: string }>(
    'SELECT id::text AS id FROM drives WHERE company_id = $1 AND title = $2',
    [params.companyId, params.title],
  );
  if (existing.rows[0]) {
    return existing.rows[0].id;
  }

  const inserted = await client.query<{ id: string }>(
    `INSERT INTO drives (
       company_id, title, description, location, package_details, drive_email,
       drive_date, deadline, max_arrears, registration_type, registration_url, status, created_by
     )
     VALUES (
       $1, $2, $3, $4, $5, $6,
       (CURRENT_DATE + ($7::int)),
       (now() + make_interval(days => $8::int)),
       $9, $10::registration_type, $11, $12::drive_status, $13
     )
     RETURNING id::text AS id`,
    [
      params.companyId,
      params.title,
      params.description,
      params.location,
      params.packageDetails,
      params.driveEmail,
      params.driveDateOffsetDays,
      params.deadlineOffsetDays,
      params.maxArrears,
      params.registrationType ?? 'in_portal',
      params.registrationUrl ?? null,
      params.status,
      params.createdBy,
    ],
  );
  const driveId = inserted.rows[0]!.id;

  for (const deptId of params.deptIds) {
    await client.query(
      'INSERT INTO drive_departments (drive_id, department_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [driveId, deptId],
    );
  }
  for (const batchYear of params.batches) {
    await client.query(
      'INSERT INTO drive_batches (drive_id, batch_year) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [driveId, batchYear],
    );
  }
  for (const round of params.rounds) {
    await client.query(
      `INSERT INTO drive_rounds (drive_id, round_no, name, is_final)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (drive_id, round_no) WHERE deleted_at IS NULL DO NOTHING`,
      [driveId, round.roundNo, round.name, round.isFinal],
    );
  }

  return driveId;
}

export async function seedFakeData(
  db: DbPool,
  passwords: SeedPasswords,
): Promise<SeedSummary> {
  const [superAdminHash, officerHash, coordinatorHash, studentHash] = await Promise.all([
    hashPassword(passwords.superAdmin),
    hashPassword(passwords.officer),
    hashPassword(passwords.coordinator),
    hashPassword(passwords.student),
  ]);

  return db.withTransaction(async (client) => {
    // 1. Courses / Departments (8 Aided + 17 Unaided = 25 UG courses)
    const deptIdsByCode = new Map<string, number>();
    for (const dept of FAKE_DEPARTMENTS) {
      await client.query(
        `INSERT INTO departments (code, name, stream)
         VALUES ($1, $2, $3::department_stream)
         ON CONFLICT (code) DO NOTHING`,
        [dept.code, dept.name, dept.stream],
      );
      const row = await client.query<{ id: number }>(
        'SELECT id FROM departments WHERE code = $1',
        [dept.code],
      );
      deptIdsByCode.set(dept.code, row.rows[0]!.id);
    }

    // 2. Super Admin (if absent) & Placement Officers
    await ensureUser(client, {
      name: 'Fake Super Admin',
      email: 'superadmin@campus-fake.edu',
      passwordHash: superAdminHash,
      role: 'super_admin',
      departmentId: null,
      mustChangePassword: false,
    });

    const officer1Id = await ensureUser(client, {
      name: 'Nandini Rao (Fake Officer)',
      email: 'officer1@campus-fake.edu',
      passwordHash: officerHash,
      role: 'admin',
      departmentId: null,
      mustChangePassword: false,
    });

    await ensureUser(client, {
      name: 'Suresh Menon (Fake Officer)',
      email: 'officer2@campus-fake.edu',
      passwordHash: officerHash,
      role: 'admin',
      departmentId: null,
      mustChangePassword: false,
    });

    // 3. Coordinators (1 active per selected course; demo coordinator is Unaided B.Sc. CS)
    const coordCodes = ['U-CS', 'A-CS', 'U-BCA', 'U-IT', 'U-COM'];
    for (const code of coordCodes) {
      const slug = code.toLowerCase().replace('-', '');
      await ensureUser(client, {
        name: `${code} Coordinator (Fake)`,
        email: `coord.${slug}@campus-fake.edu`,
        passwordHash: coordinatorHash,
        role: 'coordinator',
        departmentId: deptIdsByCode.get(code)!,
        mustChangePassword: false,
      });
    }

    // 4. Students (2 per course = 50 fake students across batches 2026 & 2027)
    const studentIdsByReg = new Map<string, string>();
    for (let i = 0; i < FAKE_DEPARTMENTS.length; i += 1) {
      const dept = FAKE_DEPARTMENTS[i]!;
      const deptId = deptIdsByCode.get(dept.code)!;
      const regSlug = dept.code.replace('-', '');

      for (let slot = 1; slot <= 2; slot += 1) {
        const batchYear = slot === 1 ? 2026 : i % 3 === 0 ? 2027 : 2026;
        const regNo = `${batchYear}${regSlug}${String(slot).padStart(3, '0')}`;
        const first = FIRST_NAMES[(i * 2 + slot) % FIRST_NAMES.length]!;
        const last = LAST_NAMES[(i + slot * 3) % LAST_NAMES.length]!;
        const cgpa = Number((5.8 + ((i * 7 + slot * 13) % 38) / 10).toFixed(2));
        const arrears = (i + slot) % 5 === 0 ? 2 : (i + slot) % 4 === 0 ? 1 : 0;

        const userId = await ensureUser(client, {
          name: `${first} ${last}`,
          email: `${regNo.toLowerCase()}@student-fake.edu`,
          passwordHash: studentHash,
          role: 'student',
          departmentId: deptId,
          mustChangePassword: false,
        });

        await client.query(
          `INSERT INTO student_profiles (user_id, register_no, batch_year, cgpa, arrears)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (register_no) DO NOTHING`,
          [userId, regNo, batchYear, cgpa, arrears],
        );

        studentIdsByReg.set(regNo, userId);
      }
    }

    // 4 predictable showcase students (demo student is Unaided B.Sc. Computer Science)
    const showcaseStudents = [
      { reg: '2026UCS101', name: 'Ananya Verma', cgpa: 8.9, arrears: 0, batch: 2026, dept: 'U-CS' },
      { reg: '2026UCS102', name: 'Rohan Iyer', cgpa: 7.4, arrears: 0, batch: 2026, dept: 'U-CS' },
      { reg: '2026UCS103', name: 'Kavya Nair', cgpa: 6.2, arrears: 1, batch: 2026, dept: 'U-CS' },
      { reg: '2026ACS101', name: 'Vikram Patel', cgpa: 8.1, arrears: 0, batch: 2026, dept: 'A-CS' },
    ];
    for (const s of showcaseStudents) {
      const userId = await ensureUser(client, {
        name: s.name,
        email: `${s.reg.toLowerCase()}@student-fake.edu`,
        passwordHash: studentHash,
        role: 'student',
        departmentId: deptIdsByCode.get(s.dept)!,
        mustChangePassword: false,
      });
      await client.query(
        `INSERT INTO student_profiles (user_id, register_no, batch_year, cgpa, arrears)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (register_no) DO NOTHING`,
        [userId, s.reg, s.batch, s.cgpa, s.arrears],
      );
      studentIdsByReg.set(s.reg, userId);
    }

    // 5. Companies (fake)
    const zenithId = await ensureCompany(client, 'Zenith Softworks (Fake)', 'https://zenith.example');
    const northstarId = await ensureCompany(client, 'Northstar Analytics (Fake)', 'https://northstar.example');
    const cobaltId = await ensureCompany(client, 'Cobalt Digital (Fake)', 'https://cobalt.example');
    const meridianId = await ensureCompany(client, 'Meridian Core Labs (Fake)', 'https://meridian.example');
    const harborId = await ensureCompany(client, 'Harbor Cloud Corp (Fake)', 'https://harbor.example');
    const ledgerId = await ensureCompany(client, 'LedgerBridge FinServ (Fake)', 'https://ledgerbridge.example');
    const skylineId = await ensureCompany(client, 'Skyline Tech (Fake)', 'https://skyline.example');

    const aCsId = deptIdsByCode.get('A-CS')!;
    const aMathId = deptIdsByCode.get('A-MATH')!;
    const uCsId = deptIdsByCode.get('U-CS')!;
    const uBcaId = deptIdsByCode.get('U-BCA')!;
    const uCtId = deptIdsByCode.get('U-CT')!;
    const uItId = deptIdsByCode.get('U-IT')!;
    const uCsdaId = deptIdsByCode.get('U-CSDA')!;
    const uAimlId = deptIdsByCode.get('U-AIML')!;
    const uComId = deptIdsByCode.get('U-COM')!;
    const uComCaId = deptIdsByCode.get('U-COMCA')!;
    const uComPaId = deptIdsByCode.get('U-COMPA')!;
    const uComBaId = deptIdsByCode.get('U-COMBA')!;
    const uComBiId = deptIdsByCode.get('U-COMBI')!;
    const uComAfId = deptIdsByCode.get('U-COMAF')!;
    const uComItId = deptIdsByCode.get('U-COMIT')!;
    const uBbaCaId = deptIdsByCode.get('U-BBACA')!;

    // 6. Drives (published open, published past deadline, draft, closed, commerce drive)
    const driveOpen1 = await ensureDrive(client, {
      companyId: zenithId,
      title: 'Associate Software Developer',
      description: 'Fake campus drive: web application engineering track for CS and IT graduates.',
      location: 'Bengaluru (Hybrid)',
      packageDetails: '5.5 LPA',
      driveEmail: 'careers@zenith.example',
      driveDateOffsetDays: 18,
      deadlineOffsetDays: 10,
      maxArrears: 0,
      status: 'published',
      createdBy: officer1Id,
      deptIds: [aCsId, uCsId, uBcaId, uCtId, uItId, uCsdaId, uAimlId],
      batches: [2026],
      rounds: [
        { roundNo: 1, name: 'Online Aptitude & Coding', isFinal: false },
        { roundNo: 2, name: 'Technical Interview', isFinal: false },
        { roundNo: 3, name: 'HR & Final Panel', isFinal: true },
      ],
    });

    const driveOpen2 = await ensureDrive(client, {
      companyId: northstarId,
      title: 'Data Analyst Trainee',
      description: 'Fake campus drive: SQL, BI dashboards, and reporting.',
      location: 'Chennai',
      packageDetails: '4.2 LPA',
      driveEmail: 'campus@northstar.example',
      driveDateOffsetDays: 12,
      deadlineOffsetDays: 2, // within 3 days -> shows Amber "Closing soon"
      maxArrears: null,
      status: 'published',
      createdBy: officer1Id,
      deptIds: [aMathId, aCsId, uCsId, uBcaId, uCsdaId, uComBaId],
      batches: [2026],
      rounds: [
        { roundNo: 1, name: 'SQL & Data Test', isFinal: false },
        { roundNo: 2, name: 'Case Study Interview', isFinal: true },
      ],
    });

    const drivePastDeadline = await ensureDrive(client, {
      companyId: cobaltId,
      title: 'Junior QA Analyst',
      description: 'Fake drive whose deadline has passed, showing applied drives remain visible after close.',
      location: 'Coimbatore (On-site)',
      packageDetails: '3.6 LPA',
      driveEmail: 'hiring@cobalt.example',
      driveDateOffsetDays: 5,
      deadlineOffsetDays: 2,
      maxArrears: 0,
      status: 'published',
      createdBy: officer1Id,
      deptIds: [aCsId, uCsId, uBcaId, uItId],
      batches: [2026],
      rounds: [
        { roundNo: 1, name: 'Testing Aptitude', isFinal: false },
        { roundNo: 2, name: 'Panel Interview', isFinal: true },
      ],
    });

    await ensureDrive(client, {
      companyId: meridianId,
      title: 'Product Support Associate',
      description: 'Fake draft drive not yet visible to students.',
      location: 'Remote',
      packageDetails: '4.0 LPA',
      driveEmail: 'fellows@meridian.example',
      driveDateOffsetDays: 30,
      deadlineOffsetDays: 20,
      maxArrears: 0,
      status: 'draft',
      createdBy: officer1Id,
      deptIds: [aCsId, uCsId, uItId],
      batches: [2026, 2027],
      rounds: [
        { roundNo: 1, name: 'Communication Screen', isFinal: false },
        { roundNo: 2, name: 'Final Interview', isFinal: true },
      ],
    });

    const driveClosed = await ensureDrive(client, {
      companyId: harborId,
      title: 'Cloud Support Associate',
      description: 'Fake completed drive with final round selections.',
      location: 'Pune (Hybrid)',
      packageDetails: '4.8 LPA',
      driveEmail: 'ops@harbor.example',
      driveDateOffsetDays: -10,
      deadlineOffsetDays: 1,
      maxArrears: 0,
      status: 'published',
      createdBy: officer1Id,
      deptIds: [aCsId, uCsId, uItId],
      batches: [2026],
      rounds: [
        { roundNo: 1, name: 'Networking & Systems Test', isFinal: false },
        { roundNo: 2, name: 'Final Technical & HR', isFinal: true },
      ],
    });

    await ensureDrive(client, {
      companyId: ledgerId,
      title: 'Accounts & Audit Trainee',
      description: 'Fake commerce and banking drive for UG commerce courses.',
      location: 'Coimbatore (On-site)',
      packageDetails: '3.8 LPA',
      driveEmail: 'campus@ledgerbridge.example',
      driveDateOffsetDays: 22,
      deadlineOffsetDays: 14,
      maxArrears: 1,
      status: 'published',
      createdBy: officer1Id,
      deptIds: [uComId, uComCaId, uComPaId, uComBaId, uComBiId, uComAfId, uComItId, uBbaCaId],
      batches: [2026],
      rounds: [
        { roundNo: 1, name: 'Accounting & Aptitude', isFinal: false },
        { roundNo: 2, name: 'HR Panel', isFinal: true },
      ],
    });

    const driveCompanyForm = await ensureDrive(client, {
      companyId: skylineId,
      title: 'Frontend Developer Intern',
      description: 'Fake company-form drive demonstrating external registration tracking statuses.',
      location: 'Bengaluru (Remote)',
      packageDetails: '25,000 / month stipend',
      driveEmail: 'interns@skyline.example',
      driveDateOffsetDays: 25,
      deadlineOffsetDays: 12,
      maxArrears: null,
      registrationType: 'company_form',
      registrationUrl: 'https://skyline.example/apply',
      status: 'published',
      createdBy: officer1Id,
      deptIds: [aCsId, uCsId, uBcaId, uItId, uCtId],
      batches: [2026],
      rounds: [
        { roundNo: 1, name: 'UI Task Review', isFinal: false },
        { roundNo: 2, name: 'Final Interview', isFinal: true },
      ],
    });

    // 7. Seed sample applications and results (idempotent)
    const ananyaId = studentIdsByReg.get('2026UCS101')!;
    const rohanId = studentIdsByReg.get('2026UCS102')!;
    const kavyaId = studentIdsByReg.get('2026UCS103')!;
    const vikramId = studentIdsByReg.get('2026ACS101')!;

    async function ensureApplication(driveId: string, studentId: string): Promise<string> {
      const existing = await client.query<{ id: string }>(
        'SELECT id::text AS id FROM applications WHERE drive_id = $1 AND student_id = $2',
        [driveId, studentId],
      );
      if (existing.rows[0]) {
        return existing.rows[0].id;
      }
      const inserted = await client.query<{ id: string }>(
        'INSERT INTO applications (drive_id, student_id) VALUES ($1, $2) RETURNING id::text AS id',
        [driveId, studentId],
      );
      return inserted.rows[0]!.id;
    }

    await ensureApplication(driveOpen1, ananyaId);
    await ensureApplication(driveOpen1, vikramId);
    await ensureApplication(driveOpen2, kavyaId);

    const cobaltState = await client.query<{ deadline_open: boolean }>(
      'SELECT deadline >= now() AS deadline_open FROM drives WHERE id = $1',
      [drivePastDeadline],
    );
    if (cobaltState.rows[0]?.deadline_open) {
      await ensureApplication(drivePastDeadline, ananyaId);
      await ensureApplication(drivePastDeadline, rohanId);
      await client.query(
        "UPDATE drives SET deadline = now() - interval '2 days' WHERE id = $1",
        [drivePastDeadline],
      );
    }

    const harborState = await client.query<{ status: string }>(
      'SELECT status::text AS status FROM drives WHERE id = $1',
      [driveClosed],
    );
    if (harborState.rows[0]?.status === 'published') {
      const ananyaApp = await ensureApplication(driveClosed, ananyaId);
      const rohanApp = await ensureApplication(driveClosed, rohanId);
      const vikramApp = await ensureApplication(driveClosed, vikramId);

      const roundsRes = await client.query<{ id: string; round_no: number; is_final: boolean }>(
        'SELECT id::text AS id, round_no, is_final FROM drive_rounds WHERE drive_id = $1 ORDER BY round_no',
        [driveClosed],
      );
      const r1 = roundsRes.rows.find((r) => r.round_no === 1)!;
      const r2 = roundsRes.rows.find((r) => r.is_final)!;

      // Ananya (U-CS) cleared both rounds -> selected
      await client.query(
        `INSERT INTO round_results (round_id, application_id, drive_id, outcome, uploaded_by)
         VALUES ($1, $2, $3, 'cleared', $4), ($5, $2, $3, 'cleared', $4)
         ON CONFLICT DO NOTHING`,
        [r1.id, ananyaApp, driveClosed, officer1Id, r2.id],
      );
      await client.query("UPDATE applications SET status = 'selected' WHERE id = $1", [ananyaApp]);

      // Rohan (U-CS) cleared round 1, absent round 2 -> rejected
      await client.query(
        `INSERT INTO round_results (round_id, application_id, drive_id, outcome, uploaded_by)
         VALUES ($1, $2, $3, 'cleared', $4), ($5, $2, $3, 'absent', $4)
         ON CONFLICT DO NOTHING`,
        [r1.id, rohanApp, driveClosed, officer1Id, r2.id],
      );
      await client.query("UPDATE applications SET status = 'rejected' WHERE id = $1", [rohanApp]);

      // Vikram (A-CS) cleared round 1 (awaiting final) -> shortlisted
      await client.query(
        `INSERT INTO round_results (round_id, application_id, drive_id, outcome, uploaded_by)
         VALUES ($1, $2, $3, 'cleared', $4)
         ON CONFLICT DO NOTHING`,
        [r1.id, vikramApp, driveClosed, officer1Id],
      );
      await client.query("UPDATE applications SET status = 'shortlisted' WHERE id = $1", [vikramApp]);

      await client.query(
        "UPDATE drives SET status = 'closed', deadline = now() - interval '15 days' WHERE id = $1",
        [driveClosed],
      );
    }

    // Fake company-form tracking examples (no binary proof files needed).
    // Ananya: submitted (awaiting officer verification)
    await client.query(
      `INSERT INTO drive_form_tracking (
         drive_id, student_id, form_status, link_opened_at, first_submitted_at,
         submitted_at, share_consent, share_consent_at
       )
       VALUES (
         $1, $2, 'submitted', now() - interval '2 days', now() - interval '1 day',
         now() - interval '1 day', TRUE, now() - interval '1 day'
       )
       ON CONFLICT (drive_id, student_id) DO NOTHING`,
      [driveCompanyForm, ananyaId],
    );

    // Rohan: confirmed by officer
    const rohanTracking = await client.query<{ id: string }>(
      `INSERT INTO drive_form_tracking (
         drive_id, student_id, form_status, link_opened_at, first_submitted_at,
         submitted_at, share_consent, share_consent_at, reviewed_by, reviewed_at, confirmed_via
       )
       VALUES (
         $1, $2, 'confirmed', now() - interval '3 days', now() - interval '2 days',
         now() - interval '2 days', TRUE, now() - interval '2 days', $3, now() - interval '1 day', 'manual'
       )
       ON CONFLICT (drive_id, student_id) DO NOTHING
       RETURNING id::text AS id`,
      [driveCompanyForm, rohanId, officer1Id],
    );
    if (rohanTracking.rows[0]) {
      await client.query("SET LOCAL placement.staff_confirm = 'on'");
      await client.query(
        `INSERT INTO applications (drive_id, student_id, share_consent, share_consent_at)
         VALUES ($1, $2, TRUE, now() - interval '2 days')
         ON CONFLICT (drive_id, student_id) DO NOTHING`,
        [driveCompanyForm, rohanId],
      );
      await client.query("SET LOCAL placement.staff_confirm = 'off'");
    }

    // Kavya: rejected with reason
    await client.query(
      `INSERT INTO drive_form_tracking (
         drive_id, student_id, form_status, link_opened_at, first_submitted_at,
         submitted_at, share_consent, reviewed_by, reviewed_at, rejection_reason
       )
       VALUES (
         $1, $2, 'rejected', now() - interval '3 days', now() - interval '2 days',
         now() - interval '2 days', FALSE, $3, now() - interval '6 hours',
         'Screenshot was cropped. Please upload a full confirmation view.'
       )
       ON CONFLICT (drive_id, student_id) DO NOTHING`,
      [driveCompanyForm, kavyaId, officer1Id],
    );

    // Vikram: link opened only
    await client.query(
      `INSERT INTO drive_form_tracking (
         drive_id, student_id, form_status, link_opened_at
       )
       VALUES ($1, $2, 'link_opened', now() - interval '12 hours')
       ON CONFLICT (drive_id, student_id) DO NOTHING`,
      [driveCompanyForm, vikramId],
    );

    // 8. Curated course-wise preparation materials across all 3 categories
    await syncCuratedPrepLinks(client, officer1Id, deptIdsByCode);

    const counts = await client.query<{
      departments: string;
      users: string;
      students: string;
      companies: string;
      drives: string;
      applications: string;
      prep_materials: string;
    }>(`
      SELECT
        (SELECT count(*)::text FROM departments) AS departments,
        (SELECT count(*)::text FROM users) AS users,
        (SELECT count(*)::text FROM student_profiles) AS students,
        (SELECT count(*)::text FROM companies) AS companies,
        (SELECT count(*)::text FROM drives) AS drives,
        (SELECT count(*)::text FROM applications) AS applications,
        (SELECT count(*)::text FROM prep_materials) AS prep_materials
    `);
    const row = counts.rows[0]!;
    return {
      departments: Number(row.departments),
      users: Number(row.users),
      students: Number(row.students),
      companies: Number(row.companies),
      drives: Number(row.drives),
      applications: Number(row.applications),
      prepMaterials: Number(row.prep_materials),
    };
  });
}
