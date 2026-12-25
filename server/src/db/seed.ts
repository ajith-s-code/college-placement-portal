import { hashPassword } from './bootstrap.js';
import type { DbClient, DbPool } from './types.js';

// Fake campus data only — never use real student/staff details.
export const FAKE_DEPARTMENTS: ReadonlyArray<{ code: string; name: string }> = [
  { code: 'CSE', name: 'Computer Science and Engineering' },
  { code: 'IT', name: 'Information Technology' },
  { code: 'ECE', name: 'Electronics and Communication Engineering' },
  { code: 'EEE', name: 'Electrical and Electronics Engineering' },
  { code: 'MECH', name: 'Mechanical Engineering' },
  { code: 'CIVIL', name: 'Civil Engineering' },
  { code: 'AIDS', name: 'Artificial Intelligence and Data Science' },
  { code: 'AIML', name: 'Artificial Intelligence and Machine Learning' },
  { code: 'CSBS', name: 'Computer Science and Business Systems' },
  { code: 'CYBER', name: 'Cyber Security' },
  { code: 'CHEM', name: 'Chemical Engineering' },
  { code: 'BIOTECH', name: 'Biotechnology' },
  { code: 'BIOMED', name: 'Biomedical Engineering' },
  { code: 'AERO', name: 'Aeronautical Engineering' },
  { code: 'AUTO', name: 'Automobile Engineering' },
  { code: 'PROD', name: 'Production Engineering' },
  { code: 'MECHT', name: 'Mechatronics Engineering' },
  { code: 'ROBO', name: 'Robotics and Automation' },
  { code: 'TEXT', name: 'Textile Technology' },
  { code: 'FOOD', name: 'Food Technology' },
  { code: 'AGRI', name: 'Agricultural Engineering' },
  { code: 'EIE', name: 'Electronics and Instrumentation Engineering' },
  { code: 'MATH', name: 'Mathematics' },
  { code: 'PHYS', name: 'Physics' },
  { code: 'CHEMSC', name: 'Chemistry' },
  { code: 'MBA', name: 'Master of Business Administration' },
  { code: 'MCA', name: 'Master of Computer Applications' },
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
    minCgpa: number;
    maxArrears: number | null;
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
       drive_date, deadline, min_cgpa, max_arrears, status, created_by
     )
     VALUES (
       $1, $2, $3, $4, $5, $6,
       (CURRENT_DATE + ($7::int)),
       (now() + make_interval(days => $8::int)),
       $9, $10, $11::drive_status, $12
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
      params.minCgpa,
      params.maxArrears,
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
       ON CONFLICT (drive_id, round_no) DO NOTHING`,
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
    // 1. Departments (27 campus departments)
    const deptIdsByCode = new Map<string, number>();
    for (const dept of FAKE_DEPARTMENTS) {
      await client.query(
        'INSERT INTO departments (code, name) VALUES ($1, $2) ON CONFLICT (code) DO NOTHING',
        [dept.code, dept.name],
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

    // 3. Coordinators (1 active per selected department)
    const coordDeptCodes = ['CSE', 'IT', 'ECE', 'EEE', 'MECH'];
    for (const code of coordDeptCodes) {
      await ensureUser(client, {
        name: `${code} Coordinator (Fake)`,
        email: `coord.${code.toLowerCase()}@campus-fake.edu`,
        passwordHash: coordinatorHash,
        role: 'coordinator',
        departmentId: deptIdsByCode.get(code)!,
        mustChangePassword: false,
      });
    }

    // 4. Students (2 per department = 54 fake students across batches 2026 & 2027)
    const studentIdsByReg = new Map<string, string>();

    for (let i = 0; i < FAKE_DEPARTMENTS.length; i += 1) {
      const dept = FAKE_DEPARTMENTS[i]!;
      const deptId = deptIdsByCode.get(dept.code)!;

      for (let slot = 1; slot <= 2; slot += 1) {
        const batchYear = slot === 1 ? 2026 : i % 3 === 0 ? 2027 : 2026;
        const regNo = `${batchYear}${dept.code}${String(slot).padStart(3, '0')}`;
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

    // Also add 4 predictable CSE 2026 showcase students for clear test scenarios
    const showcaseStudents = [
      { reg: '2026CSE101', name: 'Ananya Verma', cgpa: 8.9, arrears: 0, batch: 2026, dept: 'CSE' },
      { reg: '2026CSE102', name: 'Rohan Iyer', cgpa: 7.4, arrears: 0, batch: 2026, dept: 'CSE' },
      { reg: '2026CSE103', name: 'Kavya Nair', cgpa: 6.2, arrears: 1, batch: 2026, dept: 'CSE' },
      { reg: '2026IT101', name: 'Vikram Patel', cgpa: 8.1, arrears: 0, batch: 2026, dept: 'IT' },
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
    const cobaltId = await ensureCompany(client, 'Cobalt Systems (Fake)', 'https://cobalt.example');
    const meridianId = await ensureCompany(client, 'Meridian Core Labs (Fake)', 'https://meridian.example');
    const harborId = await ensureCompany(client, 'Harbor Cloud Corp (Fake)', 'https://harbor.example');
    const ridgeId = await ensureCompany(client, 'Ridge Engineering (Fake)', 'https://ridge.example');

    const cseId = deptIdsByCode.get('CSE')!;
    const itId = deptIdsByCode.get('IT')!;
    const eceId = deptIdsByCode.get('ECE')!;
    const eeeId = deptIdsByCode.get('EEE')!;
    const mechId = deptIdsByCode.get('MECH')!;
    const aidsId = deptIdsByCode.get('AIDS')!;

    // 6. Drives (published open, published past deadline, draft, closed)
    const driveOpen1 = await ensureDrive(client, {
      companyId: zenithId,
      title: 'Associate Software Engineer',
      description: 'Fake campus drive: full-stack web engineering track.',
      location: 'Bengaluru (Hybrid)',
      packageDetails: '8.5 LPA',
      driveEmail: 'careers@zenith.example',
      driveDateOffsetDays: 18,
      deadlineOffsetDays: 10,
      minCgpa: 7.0,
      maxArrears: 0,
      status: 'published',
      createdBy: officer1Id,
      deptIds: [cseId, itId, aidsId, eceId],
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
      description: 'Fake campus drive: SQL, BI dashboards, and business storytelling.',
      location: 'Chennai',
      packageDetails: '6.2 LPA',
      driveEmail: 'campus@northstar.example',
      driveDateOffsetDays: 12,
      deadlineOffsetDays: 3,
      minCgpa: 6.0,
      maxArrears: null,
      status: 'published',
      createdBy: officer1Id,
      deptIds: [cseId, itId, eceId, eeeId, aidsId],
      batches: [2026],
      rounds: [
        { roundNo: 1, name: 'SQL & Data Test', isFinal: false },
        { roundNo: 2, name: 'Case Study Interview', isFinal: true },
      ],
    });

    const drivePastDeadline = await ensureDrive(client, {
      companyId: cobaltId,
      title: 'Embedded Firmware Intern',
      description: 'Fake drive whose deadline has passed, showing applied drives remain visible after close.',
      location: 'Hyderabad (On-site)',
      packageDetails: '25,000/month stipend (PPO 7.5 LPA)',
      driveEmail: 'hiring@cobalt.example',
      driveDateOffsetDays: 5,
      deadlineOffsetDays: 2, // temporarily future so seed application trigger passes, updated below
      minCgpa: 7.0,
      maxArrears: 0,
      status: 'published',
      createdBy: officer1Id,
      deptIds: [cseId, eceId, eeeId],
      batches: [2026],
      rounds: [
        { roundNo: 1, name: 'Microcontroller Screening', isFinal: false },
        { roundNo: 2, name: 'Panel Interview', isFinal: true },
      ],
    });

    await ensureDrive(client, {
      companyId: meridianId,
      title: 'Product Engineering Fellow',
      description: 'Fake draft drive not yet visible to students.',
      location: 'Remote',
      packageDetails: '9.0 LPA',
      driveEmail: 'fellows@meridian.example',
      driveDateOffsetDays: 30,
      deadlineOffsetDays: 20,
      minCgpa: 7.5,
      maxArrears: 0,
      status: 'draft',
      createdBy: officer1Id,
      deptIds: [cseId, itId],
      batches: [2026, 2027],
      rounds: [
        { roundNo: 1, name: 'Coding Screen', isFinal: false },
        { roundNo: 2, name: 'Design Interview', isFinal: true },
      ],
    });

    const driveClosed = await ensureDrive(client, {
      companyId: harborId,
      title: 'Cloud Operations Associate',
      description: 'Fake completed drive with final round selections.',
      location: 'Pune (Hybrid)',
      packageDetails: '6.8 LPA',
      driveEmail: 'ops@harbor.example',
      driveDateOffsetDays: -10,
      deadlineOffsetDays: 1, // temporarily future for seeding historical rows, closed below
      minCgpa: 7.0,
      maxArrears: 0,
      status: 'published',
      createdBy: officer1Id,
      deptIds: [cseId, itId, eceId],
      batches: [2026],
      rounds: [
        { roundNo: 1, name: 'Linux & Networking Test', isFinal: false },
        { roundNo: 2, name: 'Final Technical & HR', isFinal: true },
      ],
    });

    await ensureDrive(client, {
      companyId: ridgeId,
      title: 'Graduate Mechanical Trainee',
      description: 'Fake core engineering drive for mechanical department.',
      location: 'Coimbatore (On-site)',
      packageDetails: '5.5 LPA',
      driveEmail: 'campus@ridge.example',
      driveDateOffsetDays: 22,
      deadlineOffsetDays: 14,
      minCgpa: 6.5,
      maxArrears: 1,
      status: 'published',
      createdBy: officer1Id,
      deptIds: [mechId],
      batches: [2026],
      rounds: [
        { roundNo: 1, name: 'Core Aptitude', isFinal: false },
        { roundNo: 2, name: 'Technical Panel', isFinal: true },
      ],
    });

    // 7. Seed sample applications and results (idempotent)
    const ananyaId = studentIdsByReg.get('2026CSE101')!;
    const rohanId = studentIdsByReg.get('2026CSE102')!;
    const kavyaId = studentIdsByReg.get('2026CSE103')!;
    const vikramId = studentIdsByReg.get('2026IT101')!;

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

    // Open drive 1: Ananya registered; Vikram registered
    await ensureApplication(driveOpen1, ananyaId);
    await ensureApplication(driveOpen1, vikramId);

    // Open drive 2: Kavya eligible (6.2, 1 arrear, no arrear limit) and registered
    await ensureApplication(driveOpen2, kavyaId);

    // Past-deadline drive: only apply if still open (first run), then push deadline to past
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

    // Closed historical drive: seed applications + round results, then close drive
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

      // Ananya cleared both rounds -> selected
      await client.query(
        `INSERT INTO round_results (round_id, application_id, drive_id, outcome, uploaded_by)
         VALUES ($1, $2, $3, 'cleared', $4), ($5, $2, $3, 'cleared', $4)
         ON CONFLICT DO NOTHING`,
        [r1.id, ananyaApp, driveClosed, officer1Id, r2.id],
      );
      await client.query("UPDATE applications SET status = 'selected' WHERE id = $1", [ananyaApp]);

      // Rohan cleared round 1, absent round 2 -> rejected
      await client.query(
        `INSERT INTO round_results (round_id, application_id, drive_id, outcome, uploaded_by)
         VALUES ($1, $2, $3, 'cleared', $4), ($5, $2, $3, 'absent', $4)
         ON CONFLICT DO NOTHING`,
        [r1.id, rohanApp, driveClosed, officer1Id, r2.id],
      );
      await client.query("UPDATE applications SET status = 'rejected' WHERE id = $1", [rohanApp]);

      // Vikram cleared round 1 (not yet recorded for final) -> shortlisted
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

    // 8. Preparation materials across all 3 categories
    const prepRows: ReadonlyArray<{
      title: string;
      category: 'aptitude' | 'technical' | 'interview';
      url: string;
    }> = [
      {
        title: 'Quantitative Aptitude Formula Sheet (Fake)',
        category: 'aptitude',
        url: 'https://prep.example/aptitude-formulas',
      },
      {
        title: 'Logical Reasoning Practice Set 1 (Fake)',
        category: 'aptitude',
        url: 'https://prep.example/logical-set-1',
      },
      {
        title: 'Core Data Structures Revision Guide (Fake)',
        category: 'technical',
        url: 'https://prep.example/dsa-revision',
      },
      {
        title: 'SQL Joins and Indexing Workbook (Fake)',
        category: 'technical',
        url: 'https://prep.example/sql-workbook',
      },
      {
        title: 'Behavioral Interview STAR Worksheet (Fake)',
        category: 'interview',
        url: 'https://prep.example/star-worksheet',
      },
      {
        title: 'Mock Technical Interview Checklist (Fake)',
        category: 'interview',
        url: 'https://prep.example/mock-checklist',
      },
    ];

    for (const item of prepRows) {
      const exists = await client.query<{ id: string }>(
        'SELECT id::text AS id FROM prep_materials WHERE title = $1 AND category = $2::prep_category',
        [item.title, item.category],
      );
      if (!exists.rows[0]) {
        await client.query(
          `INSERT INTO prep_materials (title, category, content_url, uploaded_by)
           VALUES ($1, $2::prep_category, $3, $4)`,
          [item.title, item.category, item.url, officer1Id],
        );
      }
    }

    // Return accurate totals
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
