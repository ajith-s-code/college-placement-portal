import { Router } from 'express';
import { z } from 'zod';
import { writeAuditLog } from '../auth/audit.js';
import type { DbPool } from '../db/types.js';
import { loadDriveImages, loadDriveNextSteps } from '../drives/nextSteps.js';
import { requirePasswordChanged, requireRole } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { enqueueNotification } from '../notifications/enqueue.js';
import { buildPaginated, parsePagination } from '../utils/pagination.js';
import { getPgErrorCode, parseBigIntIdString } from '../utils/validation.js';

export interface CoordinatorRouterDeps {
  db: DbPool;
}

const reviewChangeRequestSchema = z
  .object({
    note: z.string().trim().max(500).optional(),
  })
  .strict();

const REVIEW_POST_RE = /^\/profile-change-requests\/\d+\/(approve|reject)$/;

/**
 * Staff Coordinator API scoped exclusively to req.auth.user.departmentId.
 * Strictly read-only EXCEPT approving/rejecting profile change requests
 * for students currently in the Staff Coordinator's own course.
 * Never accepts departmentId from params, query, or request body.
 */
export function createCoordinatorRouter(deps: CoordinatorRouterDeps): Router {
  const router = Router();
  router.use(requirePasswordChanged, requireRole('coordinator'));

  // Explicitly refuse any write attempt under /api/coordinator/* except profile change reviews.
  router.use((req, _res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
      if (req.method === 'POST' && REVIEW_POST_RE.test(req.path)) {
        next();
        return;
      }
      next(
        new AppError(403, 'Staff Coordinators have read-only access.', {
          code: 'read_only',
        }),
      );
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
      throw new AppError(403, 'This drive does not belong to your course.');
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
         (SELECT count(*)::text FROM users u WHERE u.department_id = d.id AND u.role = 'student' AND u.is_active AND u.deleted_at IS NULL) AS total_students,
         (
           SELECT count(*)::text
           FROM drives dr
           JOIN drive_departments dd ON dd.drive_id = dr.id
           WHERE dd.department_id = d.id AND dr.status = 'published' AND dr.deadline >= now() AND dr.deleted_at IS NULL
         ) AS open_drives,
         (
           SELECT count(*)::text
           FROM applications a
           JOIN drives dr ON dr.id = a.drive_id
           JOIN users u ON u.id = a.student_id
           LEFT JOIN drive_form_tracking ft ON ft.drive_id = a.drive_id AND ft.student_id = a.student_id
           WHERE u.department_id = d.id
             AND a.status <> 'withdrawn'
             AND (dr.registration_type = 'in_portal' OR ft.form_status IN ('submitted', 'confirmed'))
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
       WHERE dd.department_id = $1 AND d.status <> 'draft' AND d.deleted_at IS NULL`,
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
      registration_type: 'in_portal' | 'company_form';
      registration_url: string | null;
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
         d.registration_type::text AS registration_type,
         d.registration_url,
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
           LEFT JOIN drive_form_tracking ft ON ft.drive_id = a.drive_id AND ft.student_id = a.student_id
           WHERE a.drive_id = d.id
             AND u.department_id = $1
             AND a.status <> 'withdrawn'
             AND (d.registration_type = 'in_portal' OR ft.form_status IN ('submitted', 'confirmed'))
         ) AS registered_count
       FROM drives d
       JOIN drive_departments dd ON dd.drive_id = d.id
       JOIN companies c ON c.id = d.company_id
       WHERE dd.department_id = $1 AND d.status <> 'draft' AND d.deleted_at IS NULL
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
          registrationType: r.registration_type,
          registrationUrl: r.registration_url,
          eligibleCount: Number(r.eligible_count),
          registeredCount: Number(r.registered_count),
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  router.get('/drives/:driveId/details', async (req, res) => {
    const deptId = req.auth!.user.departmentId!;
    const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');

    const driveRes = await deps.db.query<{
      id: string;
      title: string;
      description: string | null;
      location: string | null;
      package_details: string | null;
      company_link: string | null;
      no_link_provided: boolean;
      cgpa_note: string | null;
      registration_type: 'in_portal' | 'company_form';
      registration_url: string | null;
    }>(
      `SELECT
         d.id::text AS id,
         d.title,
         d.description,
         d.location,
         d.package_details,
         d.company_link,
         d.no_link_provided,
         d.cgpa_note,
         d.registration_type::text AS registration_type,
         d.registration_url
       FROM drives d
       JOIN drive_departments dd ON dd.drive_id = d.id
       WHERE d.id = $1 AND dd.department_id = $2 AND d.status <> 'draft' AND d.deleted_at IS NULL`,
      [driveId, deptId],
    );
    const drive = driveRes.rows[0];
    if (!drive) {
      throw new AppError(404, 'Drive not found in your course.');
    }

    const [images, nextSteps, roundsRes] = await Promise.all([
      loadDriveImages(deps.db, driveId),
      loadDriveNextSteps(deps.db, driveId),
      deps.db.query<{ id: string; round_no: number; name: string; is_final: boolean }>(
        `SELECT id::text AS id, round_no, name, is_final
         FROM drive_rounds
         WHERE drive_id = $1 AND deleted_at IS NULL
         ORDER BY round_no ASC`,
        [driveId],
      ),
    ]);

    res.status(200).json({
      drive: {
        id: drive.id,
        title: drive.title,
        description: drive.description,
        location: drive.location,
        packageDetails: drive.package_details,
        companyLink: drive.company_link,
        noLinkProvided: drive.no_link_provided,
        cgpaNote: drive.cgpa_note,
        registrationType: drive.registration_type,
        registrationUrl: drive.registration_url,
        rounds: roundsRes.rows.map((r) => ({
          id: r.id,
          roundNo: r.round_no,
          name: r.name,
          isFinal: r.is_final,
        })),
        images,
        nextSteps,
      },
    });
  });

  router.get('/drives/:driveId/eligible-not-registered', async (req, res) => {
    const deptId = req.auth!.user.departmentId!;
    const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
    await requireOwnDeptDrive(driveId, deptId);
    const pagination = parsePagination(req.query);

    const totalRes = await deps.db.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM eligible_drives e
       JOIN drives d ON d.id = e.drive_id
       JOIN users u ON u.id = e.student_id
       LEFT JOIN applications a ON a.drive_id = e.drive_id AND a.student_id = e.student_id
       LEFT JOIN drive_form_tracking ft ON ft.drive_id = e.drive_id AND ft.student_id = e.student_id
       WHERE e.drive_id = $1
         AND u.department_id = $2
         AND (
           a.id IS NULL
           OR a.status = 'withdrawn'
           OR (d.registration_type = 'company_form' AND ft.form_status = 'rejected')
         )`,
      [driveId, deptId],
    );

    const rowsRes = await deps.db.query<{
      student_id: string;
      name: string;
      email: string;
      register_no: string;
      batch_year: number;
      cgpa: string | null;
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
       JOIN drives d ON d.id = e.drive_id
       JOIN users u ON u.id = e.student_id
       JOIN student_profiles sp ON sp.user_id = u.id
       LEFT JOIN applications a ON a.drive_id = e.drive_id AND a.student_id = e.student_id
       LEFT JOIN drive_form_tracking ft ON ft.drive_id = e.drive_id AND ft.student_id = e.student_id
       WHERE e.drive_id = $1
         AND u.department_id = $2
         AND (
           a.id IS NULL
           OR a.status = 'withdrawn'
           OR (d.registration_type = 'company_form' AND ft.form_status = 'rejected')
         )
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
          cgpa: r.cgpa !== null ? Number(r.cgpa) : null,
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
       JOIN drives d ON d.id = a.drive_id
       JOIN users u ON u.id = a.student_id
       LEFT JOIN drive_form_tracking ft ON ft.drive_id = a.drive_id AND ft.student_id = a.student_id
       WHERE a.drive_id = $1
         AND u.department_id = $2
         AND (d.registration_type = 'in_portal' OR ft.form_status IN ('submitted', 'confirmed'))`,
      [driveId, deptId],
    );

    const rowsRes = await deps.db.query<{
      application_id: string;
      student_id: string;
      name: string;
      email: string;
      register_no: string;
      batch_year: number;
      cgpa: string | null;
      arrears: number;
      status: string;
      form_status: string | null;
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
         ft.form_status::text AS form_status,
         a.applied_at::text AS applied_at
       FROM applications a
       JOIN drives d ON d.id = a.drive_id
       JOIN users u ON u.id = a.student_id
       JOIN student_profiles sp ON sp.user_id = u.id
       LEFT JOIN drive_form_tracking ft ON ft.drive_id = a.drive_id AND ft.student_id = a.student_id
       WHERE a.drive_id = $1
         AND u.department_id = $2
         AND (d.registration_type = 'in_portal' OR ft.form_status IN ('submitted', 'confirmed'))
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
          cgpa: r.cgpa !== null ? Number(r.cgpa) : null,
          arrears: r.arrears,
          status: r.status,
          formStatus: r.form_status,
          appliedAt: r.applied_at,
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  // Read-only company form statuses for own course only (no screenshot/proof access).
  router.get('/drives/:driveId/form-tracking', async (req, res) => {
    const deptId = req.auth!.user.departmentId!;
    const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
    await requireOwnDeptDrive(driveId, deptId);
    const pagination = parsePagination(req.query);
    const onlyNotSubmitted = req.query.filter === 'not_submitted';

    const driveRes = await deps.db.query<{
      registration_type: 'in_portal' | 'company_form';
      max_arrears: number | null;
    }>(
      'SELECT registration_type::text AS registration_type, max_arrears FROM drives WHERE id = $1 AND deleted_at IS NULL',
      [driveId],
    );
    const drive = driveRes.rows[0];
    if (!drive) {
      throw new AppError(404, 'Drive not found.');
    }

    const baseFilter = `
      u.department_id = $2
      AND u.role = 'student'
      AND u.is_active
      AND u.deleted_at IS NULL
      AND (
        (
          EXISTS (SELECT 1 FROM drive_batches db WHERE db.drive_id = $1 AND db.batch_year = sp.batch_year)
          AND ($3::int IS NULL OR sp.arrears <= $3::int)
        )
        OR ft.id IS NOT NULL
        OR a.id IS NOT NULL
      )
      ${onlyNotSubmitted ? "AND (ft.form_status IS NULL OR ft.form_status IN ('link_opened', 'rejected'))" : ''}
    `;

    const totalRes = await deps.db.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM users u
       JOIN student_profiles sp ON sp.user_id = u.id
       LEFT JOIN drive_form_tracking ft ON ft.drive_id = $1 AND ft.student_id = u.id
       LEFT JOIN applications a ON a.drive_id = $1 AND a.student_id = u.id
       WHERE ${baseFilter}`,
      [driveId, deptId, drive.max_arrears],
    );

    const rowsRes = await deps.db.query<{
      student_id: string;
      name: string;
      email: string;
      register_no: string;
      batch_year: number;
      form_status: string | null;
      rejection_reason: string | null;
      submitted_at: string | null;
      reviewed_at: string | null;
      confirmed_via: string | null;
      application_status: string | null;
    }>(
      `SELECT
         u.id::text AS student_id,
         u.name,
         u.email,
         sp.register_no,
         sp.batch_year,
         ft.form_status::text AS form_status,
         ft.rejection_reason,
         ft.submitted_at::text AS submitted_at,
         ft.reviewed_at::text AS reviewed_at,
         ft.confirmed_via,
         a.status::text AS application_status
       FROM users u
       JOIN student_profiles sp ON sp.user_id = u.id
       LEFT JOIN drive_form_tracking ft ON ft.drive_id = $1 AND ft.student_id = u.id
       LEFT JOIN applications a ON a.drive_id = $1 AND a.student_id = u.id
       WHERE ${baseFilter}
       ORDER BY sp.register_no ASC
       LIMIT $4 OFFSET $5`,
      [driveId, deptId, drive.max_arrears, pagination.limit, pagination.offset],
    );

    res.status(200).json({
      registrationType: drive.registration_type,
      ...buildPaginated(
        rowsRes.rows.map((r) => ({
          studentId: r.student_id,
          name: r.name,
          email: r.email,
          registerNo: r.register_no,
          batchYear: r.batch_year,
          formStatus: r.form_status ?? 'not_registered',
          rejectionReason: r.rejection_reason,
          submittedAt: r.submitted_at,
          reviewedAt: r.reviewed_at,
          confirmedVia: r.confirmed_via,
          applicationStatus: r.application_status,
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    });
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
             LEFT JOIN round_results rr ON rr.round_id = dr.id AND rr.application_id = a.id AND rr.deleted_at IS NULL
             WHERE dr.drive_id = a.drive_id AND dr.deleted_at IS NULL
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

    const conditions = ["u.role = 'student'", 'u.department_id = $1', 'u.deleted_at IS NULL'];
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
      cgpa: string | null;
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
       WHERE u.id = $1 AND u.role = 'student' AND u.deleted_at IS NULL`,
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
        cgpa: student.cgpa !== null ? Number(student.cgpa) : null,
        arrears: student.arrears,
      },
    });
  });

  // --- Profile change requests (own current course only) ---
  router.get('/profile-change-requests', async (req, res) => {
    const deptId = req.auth!.user.departmentId!;
    const rawStatus = typeof req.query.status === 'string' ? req.query.status.trim() : 'pending';
    const statusFilter =
      rawStatus === 'approved' || rawStatus === 'rejected' || rawStatus === 'all'
        ? rawStatus
        : 'pending';

    const conditions = ['r.current_department_id = $1'];
    const values: unknown[] = [deptId];
    if (statusFilter !== 'all') {
      values.push(statusFilter);
      conditions.push(`r.status = $${values.length}::change_request_status`);
    }

    const rowsRes = await deps.db.query<{
      id: string;
      student_id: string;
      student_name: string;
      current_register_no: string;
      current_batch_year: number;
      current_course_name: string;
      current_course_stream: 'aided' | 'unaided';
      requested_register_no: string | null;
      requested_course_name: string | null;
      requested_course_stream: 'aided' | 'unaided' | null;
      requested_batch_year: number | null;
      reason: string | null;
      status: 'pending' | 'approved' | 'rejected';
      review_note: string | null;
      reviewed_at: string | null;
      created_at: string;
    }>(
      `SELECT
         r.id::text AS id,
         u.id::text AS student_id,
         u.name AS student_name,
         sp.register_no AS current_register_no,
         sp.batch_year AS current_batch_year,
         cd.name AS current_course_name,
         cd.stream::text AS current_course_stream,
         r.requested_register_no,
         rd.name AS requested_course_name,
         rd.stream::text AS requested_course_stream,
         r.requested_batch_year,
         r.reason,
         r.status::text AS status,
         r.review_note,
         r.reviewed_at::text AS reviewed_at,
         r.created_at::text AS created_at
       FROM profile_change_requests r
       JOIN users u ON u.id = r.student_id
       JOIN student_profiles sp ON sp.user_id = u.id
       JOIN departments cd ON cd.id = r.current_department_id
       LEFT JOIN departments rd ON rd.id = r.requested_department_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT 100`,
      values,
    );

    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        studentId: r.student_id,
        studentName: r.student_name,
        currentRegisterNo: r.current_register_no,
        currentBatchYear: r.current_batch_year,
        currentCourseName: r.current_course_name,
        currentCourseStream: r.current_course_stream,
        requestedRegisterNo: r.requested_register_no,
        requestedCourseName: r.requested_course_name,
        requestedCourseStream: r.requested_course_stream,
        requestedBatchYear: r.requested_batch_year,
        reason: r.reason,
        status: r.status,
        reviewNote: r.review_note,
        reviewedAt: r.reviewed_at,
        createdAt: r.created_at,
      })),
    });
  });

  router.post('/profile-change-requests/:id/approve', async (req, res) => {
    const deptId = req.auth!.user.departmentId!;
    const requestId = parseBigIntIdString(req.params.id, 'request ID');
    const input = reviewChangeRequestSchema.parse(req.body ?? {});

    try {
      await deps.db.withTransaction(async (client) => {
        const reqRes = await client.query<{
          id: string;
          student_id: string;
          current_department_id: number;
          student_live_department_id: number;
          requested_register_no: string | null;
          requested_department_id: number | null;
          requested_batch_year: number | null;
          status: string;
        }>(
          `SELECT
             r.id::text AS id,
             r.student_id::text AS student_id,
             r.current_department_id,
             u.department_id AS student_live_department_id,
             r.requested_register_no,
             r.requested_department_id,
             r.requested_batch_year,
             r.status::text AS status
           FROM profile_change_requests r
           JOIN users u ON u.id = r.student_id
           WHERE r.id = $1
           FOR UPDATE`,
          [requestId],
        );

        const row = reqRes.rows[0];
        if (!row) {
          throw new AppError(404, 'Change request not found.');
        }
        if (row.current_department_id !== deptId || row.student_live_department_id !== deptId) {
          throw new AppError(
            403,
            'Only the Staff Coordinator of the student\'s current course can approve this request.',
          );
        }
        if (row.status !== 'pending') {
          throw new AppError(409, 'This change request has already been reviewed.');
        }

        if (row.requested_register_no) {
          const dup = await client.query(
            'SELECT 1 FROM student_profiles WHERE upper(register_no) = upper($1) AND user_id <> $2',
            [row.requested_register_no, row.student_id],
          );
          if (dup.rows[0]) {
            throw new AppError(409, 'That register number is already in use.');
          }
        }

        if (row.requested_department_id !== null) {
          await client.query('UPDATE users SET department_id = $2 WHERE id = $1', [
            row.student_id,
            row.requested_department_id,
          ]);
        }

        if (row.requested_register_no !== null || row.requested_batch_year !== null) {
          await client.query(
            `UPDATE student_profiles
             SET
               register_no = COALESCE($2, register_no),
               batch_year = COALESCE($3, batch_year)
             WHERE user_id = $1`,
            [row.student_id, row.requested_register_no, row.requested_batch_year],
          );
        }

        await client.query(
          `UPDATE profile_change_requests
           SET status = 'approved', reviewed_by = $2, reviewed_at = now(), review_note = $3
           WHERE id = $1`,
          [requestId, req.auth!.user.id, input.note?.trim() || null],
        );

        await enqueueNotification(client, {
          userId: row.student_id,
          driveId: null,
          subject: 'Profile change request approved',
          message: `Your Staff Coordinator approved your profile change request.${input.note?.trim() ? ` Note: ${input.note.trim()}` : ''}`,
          eventKey: `profile_change_approved:${requestId}`,
        });

        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'profile_change.approved',
          details: {
            requestId,
            studentId: row.student_id,
            requestedRegisterNo: row.requested_register_no,
            requestedDepartmentId: row.requested_department_id,
            requestedBatchYear: row.requested_batch_year,
          },
        });
      });
    } catch (err) {
      if (getPgErrorCode(err) === '23505') {
        throw new AppError(409, 'That register number is already in use.');
      }
      throw err;
    }

    res.status(200).json({ message: 'Change request approved.' });
  });

  router.post('/profile-change-requests/:id/reject', async (req, res) => {
    const deptId = req.auth!.user.departmentId!;
    const requestId = parseBigIntIdString(req.params.id, 'request ID');
    const input = reviewChangeRequestSchema.parse(req.body ?? {});

    await deps.db.withTransaction(async (client) => {
      const reqRes = await client.query<{
        id: string;
        student_id: string;
        current_department_id: number;
        student_live_department_id: number;
        status: string;
      }>(
        `SELECT
           r.id::text AS id,
           r.student_id::text AS student_id,
           r.current_department_id,
           u.department_id AS student_live_department_id,
           r.status::text AS status
         FROM profile_change_requests r
         JOIN users u ON u.id = r.student_id
         WHERE r.id = $1
         FOR UPDATE`,
        [requestId],
      );

      const row = reqRes.rows[0];
      if (!row) {
        throw new AppError(404, 'Change request not found.');
      }
      if (row.current_department_id !== deptId || row.student_live_department_id !== deptId) {
        throw new AppError(
          403,
          'Only the Staff Coordinator of the student\'s current course can reject this request.',
        );
      }
      if (row.status !== 'pending') {
        throw new AppError(409, 'This change request has already been reviewed.');
      }

      await client.query(
        `UPDATE profile_change_requests
         SET status = 'rejected', reviewed_by = $2, reviewed_at = now(), review_note = $3
         WHERE id = $1`,
        [requestId, req.auth!.user.id, input.note?.trim() || null],
      );

      await enqueueNotification(client, {
        userId: row.student_id,
        driveId: null,
        subject: 'Profile change request rejected',
        message: `Your Staff Coordinator rejected your profile change request.${input.note?.trim() ? ` Reason: ${input.note.trim()}` : ''}`,
        eventKey: `profile_change_rejected:${requestId}`,
      });

      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: 'profile_change.rejected',
        details: {
          requestId,
          studentId: row.student_id,
          note: input.note?.trim() || null,
        },
      });
    });

    res.status(200).json({ message: 'Change request rejected.' });
  });

  return router;
}
