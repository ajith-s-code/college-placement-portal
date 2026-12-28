import { Router } from 'express';
import type { DbPool } from '../db/types.js';
import { requirePasswordChanged, requireRole } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { buildPaginated, parsePagination } from '../utils/pagination.js';
import { parseBigIntIdString } from '../utils/validation.js';

export interface CoordinatorRouterDeps {
  db: DbPool;
}

/**
 * Strictly read-only coordinator API scoped exclusively to req.auth.user.departmentId.
 * Never accepts departmentId from params, query, or request body.
 */
export function createCoordinatorRouter(deps: CoordinatorRouterDeps): Router {
  const router = Router();
  router.use(requirePasswordChanged, requireRole('coordinator'));

  // Explicitly refuse any write attempt under /api/coordinator/*
  router.use((req, _res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
      next(new AppError(403, 'Coordinators have read-only access.', { code: 'read_only' }));
      return;
    }
    next();
  });

  const requireOwnDeptDrive = async (driveId: string, departmentId: number): Promise<void> => {
    const check = await deps.db.query(
      'SELECT 1 FROM drive_departments WHERE drive_id = $1 AND department_id = $2',
      [driveId, departmentId],
    );
    if (!check.rows[0]) {
      throw new AppError(403, 'This drive does not belong to your department.');
    }
  };

  router.get('/overview', async (req, res) => {
    const deptId = req.auth!.user.departmentId!;
    const summaryRes = await deps.db.query<{
      department_code: string;
      department_name: string;
      department_stream: 'aided' | 'unaided';
      total_students: string;
      open_drives: string;
      registered_count: string;
      selected_count: string;
    }>(
      `SELECT
         d.code AS department_code,
         d.name AS department_name,
         d.stream::text AS department_stream,
         (SELECT count(*)::text FROM users u WHERE u.department_id = d.id AND u.role = 'student' AND u.is_active) AS total_students,
         (
           SELECT count(*)::text
           FROM drives dr
           JOIN drive_departments dd ON dd.drive_id = dr.id
           WHERE dd.department_id = d.id AND dr.status = 'published' AND dr.deadline >= now()
         ) AS open_drives,
         (
           SELECT count(*)::text
           FROM applications a
           JOIN users u ON u.id = a.student_id
           WHERE u.department_id = d.id AND a.status <> 'withdrawn'
         ) AS registered_count,
         (
           SELECT count(*)::text
           FROM applications a
           JOIN users u ON u.id = a.student_id
           WHERE u.department_id = d.id AND a.status = 'selected'
         ) AS selected_count
       FROM departments d
       WHERE d.id = $1`,
      [deptId],
    );

    const row = summaryRes.rows[0]!;
    res.status(200).json({
      department: {
        id: deptId,
        code: row.department_code,
        name: row.department_name,
        stream: row.department_stream,
      },
      totalStudents: Number(row.total_students),
      openDrives: Number(row.open_drives),
      activeRegistrations: Number(row.registered_count),
      selections: Number(row.selected_count),
    });
  });

  router.get('/drives', async (req, res) => {
    const deptId = req.auth!.user.departmentId!;
    const pagination = parsePagination(req.query);

    const totalRes = await deps.db.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM drives d
       JOIN drive_departments dd ON dd.drive_id = d.id
       WHERE dd.department_id = $1 AND d.status <> 'draft'`,
      [deptId],
    );

    const rowsRes = await deps.db.query<{
      id: string;
      title: string;
      company_name: string;
      location: string | null;
      package_details: string | null;
      drive_date: string;
      deadline: string;
      status: string;
      eligible_count: string;
      registered_count: string;
    }>(
      `SELECT
         d.id::text AS id,
         d.title,
         c.name AS company_name,
         d.location,
         d.package_details,
         d.drive_date::text AS drive_date,
         d.deadline::text AS deadline,
         d.status::text AS status,
         (
           SELECT count(*)::text
           FROM eligible_drives e
           JOIN users u ON u.id = e.student_id
           WHERE e.drive_id = d.id AND u.department_id = $1
         ) AS eligible_count,
         (
           SELECT count(*)::text
           FROM applications a
           JOIN users u ON u.id = a.student_id
           WHERE a.drive_id = d.id AND u.department_id = $1 AND a.status <> 'withdrawn'
         ) AS registered_count
       FROM drives d
       JOIN drive_departments dd ON dd.drive_id = d.id
       JOIN companies c ON c.id = d.company_id
       WHERE dd.department_id = $1 AND d.status <> 'draft'
       ORDER BY d.deadline DESC
       LIMIT $2 OFFSET $3`,
      [deptId, pagination.limit, pagination.offset],
    );

    res.status(200).json(
      buildPaginated(
        rowsRes.rows.map((r) => ({
          id: r.id,
          title: r.title,
          companyName: r.company_name,
          location: r.location,
          packageDetails: r.package_details,
          driveDate: r.drive_date,
          deadline: r.deadline,
          status: r.status,
          eligibleCount: Number(r.eligible_count),
          registeredCount: Number(r.registered_count),
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  router.get('/drives/:driveId/eligible-not-registered', async (req, res) => {
    const deptId = req.auth!.user.departmentId!;
    const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
    await requireOwnDeptDrive(driveId, deptId);
    const pagination = parsePagination(req.query);

    const totalRes = await deps.db.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM eligible_drives e
       JOIN users u ON u.id = e.student_id
       LEFT JOIN applications a ON a.drive_id = e.drive_id AND a.student_id = e.student_id
       WHERE e.drive_id = $1
         AND u.department_id = $2
         AND (a.id IS NULL OR a.status = 'withdrawn')`,
      [driveId, deptId],
    );

    const rowsRes = await deps.db.query<{
      student_id: string;
      name: string;
      email: string;
      register_no: string;
      batch_year: number;
      cgpa: string;
      arrears: number;
      application_status: string | null;
    }>(
      `SELECT
         u.id::text AS student_id,
         u.name,
         u.email,
         sp.register_no,
         sp.batch_year,
         sp.cgpa::text AS cgpa,
         sp.arrears,
         a.status::text AS application_status
       FROM eligible_drives e
       JOIN users u ON u.id = e.student_id
       JOIN student_profiles sp ON sp.user_id = u.id
       LEFT JOIN applications a ON a.drive_id = e.drive_id AND a.student_id = e.student_id
       WHERE e.drive_id = $1
         AND u.department_id = $2
         AND (a.id IS NULL OR a.status = 'withdrawn')
       ORDER BY sp.register_no ASC
       LIMIT $3 OFFSET $4`,
      [driveId, deptId, pagination.limit, pagination.offset],
    );

    res.status(200).json(
      buildPaginated(
        rowsRes.rows.map((r) => ({
          studentId: r.student_id,
          name: r.name,
          email: r.email,
          registerNo: r.register_no,
          batchYear: r.batch_year,
          cgpa: Number(r.cgpa),
          arrears: r.arrears,
          applicationStatus: r.application_status,
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  router.get('/drives/:driveId/registrations', async (req, res) => {
    const deptId = req.auth!.user.departmentId!;
    const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
    await requireOwnDeptDrive(driveId, deptId);
    const pagination = parsePagination(req.query);

    const totalRes = await deps.db.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM applications a
       JOIN users u ON u.id = a.student_id
       WHERE a.drive_id = $1 AND u.department_id = $2`,
      [driveId, deptId],
    );

    const rowsRes = await deps.db.query<{
      application_id: string;
      student_id: string;
      name: string;
      email: string;
      register_no: string;
      batch_year: number;
      cgpa: string;
      arrears: number;
      status: string;
      applied_at: string;
    }>(
      `SELECT
         a.id::text AS application_id,
         u.id::text AS student_id,
         u.name,
         u.email,
         sp.register_no,
         sp.batch_year,
         sp.cgpa::text AS cgpa,
         sp.arrears,
         a.status::text AS status,
         a.applied_at::text AS applied_at
       FROM applications a
       JOIN users u ON u.id = a.student_id
       JOIN student_profiles sp ON sp.user_id = u.id
       WHERE a.drive_id = $1 AND u.department_id = $2
       ORDER BY sp.register_no ASC
       LIMIT $3 OFFSET $4`,
      [driveId, deptId, pagination.limit, pagination.offset],
    );

    res.status(200).json(
      buildPaginated(
        rowsRes.rows.map((r) => ({
          applicationId: r.application_id,
          studentId: r.student_id,
          name: r.name,
          email: r.email,
          registerNo: r.register_no,
          batchYear: r.batch_year,
          cgpa: Number(r.cgpa),
          arrears: r.arrears,
          status: r.status,
          appliedAt: r.applied_at,
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  router.get('/drives/:driveId/results', async (req, res) => {
    const deptId = req.auth!.user.departmentId!;
    const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
    await requireOwnDeptDrive(driveId, deptId);
    const pagination = parsePagination(req.query);

    const totalRes = await deps.db.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM applications a
       JOIN users u ON u.id = a.student_id
       WHERE a.drive_id = $1 AND u.department_id = $2`,
      [driveId, deptId],
    );

    const rowsRes = await deps.db.query<{
      application_id: string;
      student_id: string;
      name: string;
      register_no: string;
      status: string;
      rounds: Array<{ roundNo: number; roundName: string; isFinal: boolean; outcome: string | null }>;
    }>(
      `SELECT
         a.id::text AS application_id,
         u.id::text AS student_id,
         u.name,
         sp.register_no,
         a.status::text AS status,
         COALESCE(
           (
             SELECT json_agg(
               json_build_object(
                 'roundNo', dr.round_no,
                 'roundName', dr.name,
                 'isFinal', dr.is_final,
                 'outcome', rr.outcome::text
               ) ORDER BY dr.round_no
             )
             FROM drive_rounds dr
             LEFT JOIN round_results rr ON rr.round_id = dr.id AND rr.application_id = a.id
             WHERE dr.drive_id = a.drive_id
           ),
           '[]'::json
         ) AS rounds
       FROM applications a
       JOIN users u ON u.id = a.student_id
       JOIN student_profiles sp ON sp.user_id = u.id
       WHERE a.drive_id = $1 AND u.department_id = $2
       ORDER BY sp.register_no ASC
       LIMIT $3 OFFSET $4`,
      [driveId, deptId, pagination.limit, pagination.offset],
    );

    res.status(200).json(
      buildPaginated(
        rowsRes.rows.map((r) => ({
          applicationId: r.application_id,
          studentId: r.student_id,
          name: r.name,
          registerNo: r.register_no,
          status: r.status,
          rounds: r.rounds,
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  // Own-department student list (read-only; never accepts departmentId from the request; omits resume_file_id).
  router.get('/students', async (req, res) => {
    const deptId = req.auth!.user.departmentId!;
    const pagination = parsePagination(req.query);
    const searchQuery =
      typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim() : null;
    const rawFilter = typeof req.query.filter === 'string' ? req.query.filter.trim() : 'all';
    const filter =
      rawFilter === 'never_signed_in' || rawFilter === 'not_registered' ? rawFilter : 'all';

    const conditions = ["u.role = 'student'", 'u.department_id = $1'];
    const values: unknown[] = [deptId];

    if (searchQuery) {
      values.push(`%${searchQuery}%`);
      const idx = values.length;
      conditions.push(`(u.name ILIKE $${idx} OR sp.register_no ILIKE $${idx})`);
    }
    if (filter === 'never_signed_in') {
      conditions.push('u.last_login_at IS NULL');
    } else if (filter === 'not_registered') {
      conditions.push(
        `NOT EXISTS (
           SELECT 1 FROM applications a
           WHERE a.student_id = u.id AND a.status <> 'withdrawn'
         )`,
      );
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    const totalRes = await deps.db.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM users u
       JOIN student_profiles sp ON sp.user_id = u.id
       ${whereClause}`,
      values,
    );

    values.push(pagination.limit, pagination.offset);
    const rowsRes = await deps.db.query<{
      id: string;
      name: string;
      register_no: string;
      batch_year: number;
      is_active: boolean;
      activated_at: string | null;
      last_login_at: string | null;
      registered_drives_count: string;
      selected_count: string;
      selected_drives: Array<{ driveId: string; companyName: string; title: string }>;
    }>(
      `SELECT
         u.id::text AS id,
         u.name,
         sp.register_no,
         sp.batch_year,
         u.is_active,
         u.activated_at::text AS activated_at,
         u.last_login_at::text AS last_login_at,
         (
           SELECT count(*)::text
           FROM applications a
           WHERE a.student_id = u.id AND a.status <> 'withdrawn'
         ) AS registered_drives_count,
         (
           SELECT count(*)::text
           FROM applications a
           WHERE a.student_id = u.id AND a.status = 'selected'
         ) AS selected_count,
         COALESCE(
           (
             SELECT json_agg(
               json_build_object(
                 'driveId', d.id::text,
                 'companyName', c.name,
                 'title', d.title
               ) ORDER BY d.drive_date DESC, d.id DESC
             )
             FROM applications a
             JOIN drives d ON d.id = a.drive_id
             JOIN companies c ON c.id = d.company_id
             WHERE a.student_id = u.id AND a.status = 'selected'
           ),
           '[]'::json
         ) AS selected_drives
       FROM users u
       JOIN student_profiles sp ON sp.user_id = u.id
       ${whereClause}
       ORDER BY sp.batch_year DESC, sp.register_no ASC
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );

    res.status(200).json(
      buildPaginated(
        rowsRes.rows.map((r) => ({
          id: r.id,
          name: r.name,
          registerNo: r.register_no,
          batchYear: r.batch_year,
          isActive: r.is_active,
          activatedAt: r.activated_at,
          lastLoginAt: r.last_login_at,
          registeredDrivesCount: Number(r.registered_drives_count),
          selectedCount: Number(r.selected_count),
          selectedDrives: r.selected_drives,
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  // Own-department student view (explicitly omits resume_file_id per visibility rule).
  router.get('/students/:studentId', async (req, res) => {
    const deptId = req.auth!.user.departmentId!;
    const studentId = parseBigIntIdString(req.params.studentId, 'student ID');

    const studentRes = await deps.db.query<{
      id: string;
      name: string;
      email: string;
      department_id: number;
      register_no: string;
      batch_year: number;
      cgpa: string;
      arrears: number;
    }>(
      `SELECT
         u.id::text AS id,
         u.name,
         u.email,
         u.department_id,
         sp.register_no,
         sp.batch_year,
         sp.cgpa::text AS cgpa,
         sp.arrears
       FROM users u
       JOIN student_profiles sp ON sp.user_id = u.id
       WHERE u.id = $1 AND u.role = 'student'`,
      [studentId],
    );
    const student = studentRes.rows[0];
    if (!student || student.department_id !== deptId) {
      throw new AppError(403, 'You can only view students in your own department.');
    }

    res.status(200).json({
      student: {
        id: student.id,
        name: student.name,
        email: student.email,
        registerNo: student.register_no,
        batchYear: student.batch_year,
        cgpa: Number(student.cgpa),
        arrears: student.arrears,
      },
    });
  });

  return router;
}
