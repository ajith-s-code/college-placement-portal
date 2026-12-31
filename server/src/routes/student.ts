import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { writeAuditLog } from '../auth/audit.js';
import { generateOpaqueToken, sha256Hex } from '../auth/crypto.js';
import type { DbPool } from '../db/types.js';
import {
  canStudentSeeNextSteps,
  loadDriveImages,
  loadDriveNextSteps,
} from '../drives/nextSteps.js';
import { requirePasswordChanged, requireRole } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { enqueueOutboxEmail } from '../notifications/outbox.js';
import type { FileStorage } from '../storage/types.js';
import { validateUploadedFile } from '../storage/validate.js';
import {
  assertFileIsClean,
  createNoopVirusScanner,
  type VirusScanner,
} from '../storage/virusScan.js';
import { buildPaginated, parsePagination } from '../utils/pagination.js';
import { getPgErrorCode, parseBigIntIdString } from '../utils/validation.js';

export interface StudentRouterDeps {
  db: DbPool;
  storage: FileStorage;
  virusScanner?: VirusScanner;
  maxResumeBytes: number;
  maxFormProofBytes: number;
  appBaseUrl: string;
  authTokenExpiryHours: number;
}

// Strict schema: rejects any attempt to modify department, batch, arrears, register_no, email, or role directly.
// Students may update their own name and optional CGPA directly without coordinator approval.
const updateProfileSchema = z
  .object({
    name: z.string().trim().min(2, 'Name must be at least 2 characters.').max(120).optional(),
    cgpa: z
      .number()
      .min(0, 'CGPA must be between 0 and 10.')
      .max(10, 'CGPA must be between 0 and 10.')
      .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, {
        message: 'CGPA can have at most 2 decimal places.',
      })
      .nullable()
      .optional(),
  })
  .strict()
  .refine((v) => v.name !== undefined || v.cgpa !== undefined, {
    message: 'Provide a name or CGPA to update.',
  });

const createChangeRequestSchema = z
  .object({
    requestedRegisterNo: z
      .string()
      .trim()
      .toUpperCase()
      .min(3, 'Register number is too short.')
      .max(40, 'Register number is too long.')
      .regex(/^[A-Z0-9_-]+$/, 'Register number may contain only letters, numbers, _ and -.')
      .optional(),
    requestedDepartmentId: z.number().int().positive().optional(),
    requestedBatchYear: z.number().int().min(2000).max(2100).optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.requestedRegisterNo !== undefined ||
      v.requestedDepartmentId !== undefined ||
      v.requestedBatchYear !== undefined,
    { message: 'Enter at least one change to request.' },
  );

const emailChangeRequestSchema = z
  .object({
    newEmail: z.string().trim().toLowerCase().email('Enter a valid email address.').max(254),
  })
  .strict();

export function createStudentRouter(deps: StudentRouterDeps): Router {
  const router = Router();
  router.use(requirePasswordChanged, requireRole('student'));

  const resumeUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: deps.maxResumeBytes, files: 1 },
  });

  const proofUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: deps.maxFormProofBytes, files: 1 },
  });

  router.get('/profile', async (req, res) => {
    const userId = req.auth!.user.id;
    const profileRes = await deps.db.query<{
      id: string;
      name: string;
      email: string;
      register_no: string;
      batch_year: number;
      cgpa: string | null;
      arrears: number;
      resume_file_id: string | null;
      department_id: number;
      department_code: string;
      department_name: string;
      department_stream: 'aided' | 'unaided';
    }>(
      `SELECT
         u.id::text AS id,
         u.name,
         u.email,
         sp.register_no,
         sp.batch_year,
         sp.cgpa::text AS cgpa,
         sp.arrears,
         sp.resume_file_id::text AS resume_file_id,
         d.id AS department_id,
         d.code AS department_code,
         d.name AS department_name,
         d.stream::text AS department_stream
       FROM users u
       JOIN student_profiles sp ON sp.user_id = u.id
       JOIN departments d ON d.id = u.department_id
       WHERE u.id = $1`,
      [userId],
    );
    const p = profileRes.rows[0];
    if (!p) {
      throw new AppError(404, 'Student profile not found.');
    }

    res.status(200).json({
      profile: {
        id: p.id,
        name: p.name,
        email: p.email,
        registerNo: p.register_no,
        batchYear: p.batch_year,
        cgpa: p.cgpa !== null ? Number(p.cgpa) : null,
        arrears: p.arrears,
        resumeFileId: p.resume_file_id,
        department: {
          id: p.department_id,
          code: p.department_code,
          name: p.department_name,
          stream: p.department_stream,
        },
      },
    });
  });

  router.patch('/profile', async (req, res) => {
    const userId = req.auth!.user.id;
    const input = updateProfileSchema.parse(req.body);

    const updated = await deps.db.withTransaction(async (client) => {
      const currentRes = await client.query<{ name: string; cgpa: string | null }>(
        `SELECT u.name, sp.cgpa::text AS cgpa
         FROM users u
         JOIN student_profiles sp ON sp.user_id = u.id
         WHERE u.id = $1
         FOR UPDATE`,
        [userId],
      );
      const current = currentRes.rows[0];
      if (!current) {
        throw new AppError(404, 'Student profile not found.');
      }

      const nextName = input.name ?? current.name;
      const prevCgpa = current.cgpa !== null ? Number(current.cgpa) : null;
      const nextCgpa =
        input.cgpa !== undefined
          ? input.cgpa !== null
            ? Number(input.cgpa.toFixed(2))
            : null
          : prevCgpa;

      const fields: string[] = [];
      const changes: Record<string, { from: unknown; to: unknown }> = {};

      if (input.name !== undefined) {
        await client.query('UPDATE users SET name = $2 WHERE id = $1', [userId, nextName]);
        fields.push('name');
        if (nextName !== current.name) {
          changes.name = { from: current.name, to: nextName };
        }
      }

      if (input.cgpa !== undefined) {
        await client.query('UPDATE student_profiles SET cgpa = $2 WHERE user_id = $1', [
          userId,
          nextCgpa !== null ? nextCgpa.toFixed(2) : null,
        ]);
        fields.push('cgpa');
        const cgpaChanged =
          (prevCgpa === null) !== (nextCgpa === null) ||
          (prevCgpa !== null && nextCgpa !== null && Math.abs(nextCgpa - prevCgpa) > 1e-6);
        if (cgpaChanged) {
          changes.cgpa = { from: prevCgpa, to: nextCgpa };
        }
      }

      await writeAuditLog(client, {
        actorId: userId,
        action: 'student.profile_updated',
        details: { fields, changes },
      });
      return { id: userId, name: nextName, cgpa: nextCgpa };
    });

    res.status(200).json({ profile: updated });
  });

  // Course list (without internal codes) so students can request a course change.
  router.get('/departments', async (_req, res) => {
    const result = await deps.db.query<{
      id: number;
      name: string;
      stream: 'aided' | 'unaided';
    }>('SELECT id, name, stream::text AS stream FROM departments WHERE deleted_at IS NULL ORDER BY stream ASC, name ASC');
    res.status(200).json({ items: result.rows });
  });

  router.get('/profile/change-requests', async (req, res) => {
    const userId = req.auth!.user.id;
    const [reqsRes, emailRes] = await Promise.all([
      deps.db.query<{
        id: string;
        status: 'pending' | 'approved' | 'rejected';
        current_department_name: string;
        current_department_stream: 'aided' | 'unaided';
        requested_register_no: string | null;
        requested_department_id: number | null;
        requested_department_name: string | null;
        requested_department_stream: 'aided' | 'unaided' | null;
        requested_batch_year: number | null;
        requested_cgpa: string | null;
        reason: string | null;
        review_note: string | null;
        reviewed_at: string | null;
        created_at: string;
      }>(
        `SELECT
           r.id::text AS id,
           r.status::text AS status,
           cd.name AS current_department_name,
           cd.stream::text AS current_department_stream,
           r.requested_register_no,
           r.requested_department_id,
           rd.name AS requested_department_name,
           rd.stream::text AS requested_department_stream,
           r.requested_batch_year,
           r.requested_cgpa::text AS requested_cgpa,
           r.reason,
           r.review_note,
           r.reviewed_at::text AS reviewed_at,
           r.created_at::text AS created_at
         FROM profile_change_requests r
         JOIN departments cd ON cd.id = r.current_department_id
         LEFT JOIN departments rd ON rd.id = r.requested_department_id
         WHERE r.student_id = $1
         ORDER BY r.created_at DESC, r.id DESC
         LIMIT 20`,
        [userId],
      ),
      deps.db.query<{ new_email: string; expires_at: string }>(
        `SELECT new_email, expires_at::text AS expires_at
         FROM email_change_requests
         WHERE user_id = $1 AND confirmed_at IS NULL AND expires_at > now()
         ORDER BY created_at DESC
         LIMIT 1`,
        [userId],
      ),
    ]);

    res.status(200).json({
      items: reqsRes.rows.map((r) => ({
        id: r.id,
        status: r.status,
        currentCourseName: r.current_department_name,
        currentCourseStream: r.current_department_stream,
        requestedRegisterNo: r.requested_register_no,
        requestedDepartmentId: r.requested_department_id,
        requestedCourseName: r.requested_department_name,
        requestedCourseStream: r.requested_department_stream,
        requestedBatchYear: r.requested_batch_year,
        requestedCgpa: r.requested_cgpa !== null ? Number(r.requested_cgpa) : null,
        reason: r.reason,
        reviewNote: r.review_note,
        reviewedAt: r.reviewed_at,
        createdAt: r.created_at,
      })),
      pendingEmailChange: emailRes.rows[0]
        ? {
            newEmail: emailRes.rows[0].new_email,
            expiresAt: emailRes.rows[0].expires_at,
          }
        : null,
    });
  });

  router.post('/profile/change-requests', async (req, res) => {
    const userId = req.auth!.user.id;
    const input = createChangeRequestSchema.parse(req.body);

    try {
      const created = await deps.db.withTransaction(async (client) => {
        const currentRes = await client.query<{
          department_id: number;
          register_no: string;
          batch_year: number;
        }>(
          `SELECT u.department_id, sp.register_no, sp.batch_year
           FROM users u
           JOIN student_profiles sp ON sp.user_id = u.id
           WHERE u.id = $1`,
          [userId],
        );
        const current = currentRes.rows[0];
        if (!current) {
          throw new AppError(404, 'Student profile not found.');
        }

        const requestedRegisterNo =
          input.requestedRegisterNo && input.requestedRegisterNo !== current.register_no.toUpperCase()
            ? input.requestedRegisterNo
            : null;
        const requestedDepartmentId =
          input.requestedDepartmentId && input.requestedDepartmentId !== current.department_id
            ? input.requestedDepartmentId
            : null;
        const requestedBatchYear =
          input.requestedBatchYear !== undefined && input.requestedBatchYear !== current.batch_year
            ? input.requestedBatchYear
            : null;

        if (
          requestedRegisterNo === null &&
          requestedDepartmentId === null &&
          requestedBatchYear === null
        ) {
          throw new AppError(400, 'Please enter a value different from your current record.');
        }

        if (requestedRegisterNo) {
          const dupReg = await client.query(
            'SELECT 1 FROM student_profiles WHERE upper(register_no) = $1 AND user_id <> $2',
            [requestedRegisterNo, userId],
          );
          if (dupReg.rows[0]) {
            throw new AppError(409, 'That register number is already in use.');
          }
        }

        if (requestedDepartmentId !== null) {
          const deptCheck = await client.query(
            'SELECT 1 FROM departments WHERE id = $1 AND deleted_at IS NULL',
            [requestedDepartmentId],
          );
          if (!deptCheck.rows[0]) {
            throw new AppError(404, 'Selected course not found.');
          }
        }

        const insertRes = await client.query<{ id: string; status: string; created_at: string }>(
          `INSERT INTO profile_change_requests (
             student_id, current_department_id,
             requested_register_no, requested_department_id,
             requested_batch_year, reason
           )
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id::text AS id, status::text AS status, created_at::text AS created_at`,
          [
            userId,
            current.department_id,
            requestedRegisterNo,
            requestedDepartmentId,
            requestedBatchYear,
            input.reason?.trim() || null,
          ],
        );

        await writeAuditLog(client, {
          actorId: userId,
          action: 'student.profile_change_requested',
          details: {
            requestId: insertRes.rows[0]!.id,
            requestedRegisterNo,
            requestedDepartmentId,
            requestedBatchYear,
          },
        });

        return insertRes.rows[0]!;
      });

      res.status(201).json({
        request: {
          id: created.id,
          status: created.status,
          createdAt: created.created_at,
        },
        message: 'Change request sent to your Staff Coordinator. Your current details apply until approved.',
      });
    } catch (err) {
      if (getPgErrorCode(err) === '23505') {
        throw new AppError(
          409,
          'You already have a pending change request. Wait for your Staff Coordinator to review it.',
        );
      }
      throw err;
    }
  });

  router.post('/profile/email-change-request', async (req, res) => {
    const userId = req.auth!.user.id;
    const input = emailChangeRequestSchema.parse(req.body);

    await deps.db.withTransaction(async (client) => {
      const userRes = await client.query<{ name: string; email: string }>(
        'SELECT name, email FROM users WHERE id = $1',
        [userId],
      );
      const user = userRes.rows[0];
      if (!user) {
        throw new AppError(404, 'User not found.');
      }
      if (user.email.toLowerCase() === input.newEmail) {
        throw new AppError(400, 'Enter an email address different from your current email.');
      }

      const taken = await client.query(
        'SELECT 1 FROM users WHERE lower(email) = $1 AND id <> $2',
        [input.newEmail, userId],
      );
      if (taken.rows[0]) {
        throw new AppError(409, 'That email address is already in use.');
      }

      // Invalidate any earlier unconfirmed request for this user.
      await client.query(
        'DELETE FROM email_change_requests WHERE user_id = $1 AND confirmed_at IS NULL',
        [userId],
      );

      const rawToken = generateOpaqueToken(32);
      const tokenHash = sha256Hex(rawToken);
      const expiresAt = new Date(Date.now() + deps.authTokenExpiryHours * 3600 * 1000);

      await client.query(
        `INSERT INTO email_change_requests (user_id, new_email, token_hash, expires_at)
         VALUES ($1, $2, $3, $4)`,
        [userId, input.newEmail, tokenHash, expiresAt.toISOString()],
      );

      const confirmUrl = `${deps.appBaseUrl.replace(/\/$/, '')}/confirm-email-change?token=${encodeURIComponent(rawToken)}`;
      await enqueueOutboxEmail(client, {
        to: input.newEmail,
        subject: 'Confirm your new Placement Portal email address',
        text: [
          `Hello ${user.name},`,
          '',
          `You requested to change your College Placement Portal email to ${input.newEmail}.`,
          'Click the single-use link below to confirm this change:',
          confirmUrl,
          '',
          `This link expires in ${deps.authTokenExpiryHours} hours. Your old email stays active until you confirm.`,
        ].join('\n'),
      });

      await writeAuditLog(client, {
        actorId: userId,
        action: 'student.email_change_requested',
        details: { newEmail: input.newEmail },
      });
    });

    res.status(200).json({
      message:
        'A confirmation link has been sent to the new email address. Your current email stays active until you confirm it.',
    });
  });

  router.post('/profile/resume', resumeUpload.single('file'), async (req, res) => {
    const userId = req.auth!.user.id;
    const validated = validateUploadedFile({
      file: req.file,
      allowedTypes: ['pdf'],
      maxBytes: deps.maxResumeBytes,
      label: 'resume',
    });
    await assertFileIsClean({
      scanner: deps.virusScanner ?? createNoopVirusScanner(),
      buffer: req.file!.buffer,
      label: 'resume',
      db: deps.db,
      actorId: userId,
    });

    await deps.storage.put(validated.storageKey, req.file!.buffer);

    let previousStorageKey: string | null = null;
    try {
      const saved = await deps.db.withTransaction(async (client) => {
        const prevRes = await client.query<{ storage_key: string }>(
          `SELECT sf.storage_key
           FROM student_profiles sp
           JOIN stored_files sf ON sf.id = sp.resume_file_id
           WHERE sp.user_id = $1`,
          [userId],
        );
        previousStorageKey = prevRes.rows[0]?.storage_key ?? null;

        const fileInsert = await client.query<{ id: string }>(
          `INSERT INTO stored_files (
             storage_key, original_name, mime_type, size_bytes, sha256, purpose, owner_id, drive_id
           )
           VALUES ($1, $2, $3, $4, $5, 'student_resume', $6, NULL)
           RETURNING id::text AS id`,
          [
            validated.storageKey,
            validated.originalName,
            validated.mimeType,
            validated.sizeBytes,
            validated.sha256,
            userId,
          ],
        );
        const fileId = fileInsert.rows[0]!.id;

        await client.query(
          `UPDATE student_profiles
           SET resume_file_id = $2, resume_url = $3
           WHERE user_id = $1`,
          [userId, fileId, `/api/files/${fileId}`],
        );

        await writeAuditLog(client, {
          actorId: userId,
          action: 'student.resume_uploaded',
          details: { fileId, sizeBytes: validated.sizeBytes },
        });

        return { fileId };
      });

      if (previousStorageKey) {
        await deps.storage.delete(previousStorageKey);
      }

      res.status(200).json({
        resume: {
          fileId: saved.fileId,
          fileName: validated.originalName,
          sizeBytes: validated.sizeBytes,
          downloadUrl: `/api/files/${saved.fileId}`,
        },
      });
    } catch (err) {
      await deps.storage.delete(validated.storageKey);
      throw err;
    }
  });

  // Open drives: MUST be in eligible_drives AND deadline >= now(), ordered by closing time.
  router.get('/drives/open', async (req, res) => {
    const userId = req.auth!.user.id;
    const pagination = parsePagination(req.query);

    const totalRes = await deps.db.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM eligible_drives e
       JOIN drives d ON d.id = e.drive_id
       WHERE e.student_id = $1 AND d.deadline >= now()`,
      [userId],
    );

    const rowsRes = await deps.db.query<{
      id: string;
      title: string;
      company_name: string;
      location: string | null;
      package_details: string | null;
      drive_date: string;
      deadline: string;
      max_arrears: number | null;
      registration_type: 'in_portal' | 'company_form';
      registration_url: string | null;
      application_id: string | null;
      application_status: string | null;
      form_status: string | null;
      rejection_reason: string | null;
      round_count: string;
    }>(
      `SELECT
         d.id::text AS id,
         d.title,
         c.name AS company_name,
         d.location,
         d.package_details,
         d.drive_date::text AS drive_date,
         d.deadline::text AS deadline,
         d.max_arrears,
         d.registration_type::text AS registration_type,
         d.registration_url,
         a.id::text AS application_id,
         a.status::text AS application_status,
         ft.form_status::text AS form_status,
         ft.rejection_reason,
         (SELECT count(*)::text FROM drive_rounds r WHERE r.drive_id = d.id AND r.deleted_at IS NULL) AS round_count
       FROM eligible_drives e
       JOIN drives d ON d.id = e.drive_id
       JOIN companies c ON c.id = d.company_id
       LEFT JOIN applications a ON a.drive_id = d.id AND a.student_id = $1
       LEFT JOIN drive_form_tracking ft ON ft.drive_id = d.id AND ft.student_id = $1
       WHERE e.student_id = $1 AND d.deadline >= now()
       ORDER BY d.deadline ASC, d.id ASC
       LIMIT $2 OFFSET $3`,
      [userId, pagination.limit, pagination.offset],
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
          maxArrears: r.max_arrears,
          registrationType: r.registration_type,
          registrationUrl: r.registration_url,
          formStatus: r.form_status ?? 'not_registered',
          rejectionReason: r.rejection_reason,
          roundCount: Number(r.round_count),
          applicationId: r.application_id,
          applicationStatus: r.application_status,
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  // Drive detail: allowed ONLY if eligible OR already applied.
  router.get('/drives/:driveId', async (req, res) => {
    const userId = req.auth!.user.id;
    const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');

    const accessRes = await deps.db.query<{ allowed: boolean }>(
      `SELECT (
         EXISTS (SELECT 1 FROM eligible_drives e WHERE e.drive_id = $1 AND e.student_id = $2)
         OR EXISTS (SELECT 1 FROM applications a WHERE a.drive_id = $1 AND a.student_id = $2)
         OR EXISTS (SELECT 1 FROM drive_form_tracking ft WHERE ft.drive_id = $1 AND ft.student_id = $2)
       ) AS allowed`,
      [driveId, userId],
    );

    if (!accessRes.rows[0]?.allowed) {
      throw new AppError(403, 'You do not have access to this drive.');
    }

    const driveRes = await deps.db.query<{
      id: string;
      title: string;
      description: string | null;
      location: string | null;
      package_details: string | null;
      drive_email: string | null;
      drive_date: string;
      deadline: string;
      max_arrears: number | null;
      status: string;
      registration_type: 'in_portal' | 'company_form';
      registration_url: string | null;
      company_link: string | null;
      no_link_provided: boolean;
      cgpa_note: string | null;
      company_name: string;
      company_website: string | null;
      is_open: boolean;
      application_id: string | null;
      application_status: string | null;
      share_consent: boolean | null;
      form_status: string | null;
      form_proof_file_id: string | null;
      form_rejection_reason: string | null;
      form_share_consent: boolean | null;
      first_submitted_at: string | null;
      form_submitted_at: string | null;
      form_reviewed_at: string | null;
      can_resubmit: boolean;
      resubmit_deadline: string | null;
    }>(
      `SELECT
         d.id::text AS id,
         d.title,
         d.description,
         d.location,
         d.package_details,
         d.drive_email,
         d.drive_date::text AS drive_date,
         d.deadline::text AS deadline,
         d.max_arrears,
         d.status::text AS status,
         d.registration_type::text AS registration_type,
         d.registration_url,
         d.company_link,
         d.no_link_provided,
         d.cgpa_note,
         c.name AS company_name,
         c.website AS company_website,
         (d.status = 'published' AND d.deadline >= now()) AS is_open,
         a.id::text AS application_id,
         a.status::text AS application_status,
         a.share_consent,
         ft.form_status::text AS form_status,
         ft.proof_file_id::text AS form_proof_file_id,
         ft.rejection_reason AS form_rejection_reason,
         ft.share_consent AS form_share_consent,
         ft.first_submitted_at::text AS first_submitted_at,
         ft.submitted_at::text AS form_submitted_at,
         ft.reviewed_at::text AS form_reviewed_at,
         (
           d.registration_type = 'company_form'
           AND d.deleted_at IS NULL
           AND (a.status IS NULL OR a.status <> 'withdrawn')
           AND (
             (d.status = 'published' AND d.deadline >= now())
             OR (
               ft.form_status = 'rejected'
               AND ft.first_submitted_at IS NOT NULL
               AND ft.first_submitted_at <= d.deadline
               AND ft.reviewed_at IS NOT NULL
               AND ft.reviewed_at + interval '48 hours' >= now()
             )
           )
         ) AS can_resubmit,
         CASE
           WHEN ft.form_status = 'rejected'
             AND ft.first_submitted_at IS NOT NULL
             AND ft.first_submitted_at <= d.deadline
             AND ft.reviewed_at IS NOT NULL
           THEN GREATEST(d.deadline, ft.reviewed_at + interval '48 hours')::text
           ELSE d.deadline::text
         END AS resubmit_deadline
       FROM drives d
       JOIN companies c ON c.id = d.company_id
       LEFT JOIN applications a ON a.drive_id = d.id AND a.student_id = $2
       LEFT JOIN drive_form_tracking ft ON ft.drive_id = d.id AND ft.student_id = $2
       WHERE d.id = $1`,
      [driveId, userId],
    );

    const drive = driveRes.rows[0];
    if (!drive) {
      throw new AppError(404, 'Drive not found.');
    }

    const roundsRes = await deps.db.query<{
      id: string;
      round_no: number;
      name: string;
      is_final: boolean;
      outcome: string | null;
    }>(
      `SELECT
         r.id::text AS id,
         r.round_no,
         r.name,
         r.is_final,
         rr.outcome::text AS outcome
       FROM drive_rounds r
       LEFT JOIN applications a ON a.drive_id = r.drive_id AND a.student_id = $2
       LEFT JOIN round_results rr ON rr.round_id = r.id AND rr.application_id = a.id AND rr.deleted_at IS NULL
       WHERE r.drive_id = $1 AND r.deleted_at IS NULL
       ORDER BY r.round_no ASC`,
      [driveId, userId],
    );

    const [attachmentsRes, images, canSeeNextSteps] = await Promise.all([
      deps.db.query<{
        id: string;
        file_name: string;
        file_id: string | null;
        file_url: string;
      }>(
        `SELECT id::text AS id, file_name, file_id::text AS file_id, file_url
         FROM drive_attachments
         WHERE drive_id = $1
         ORDER BY id ASC`,
        [driveId],
      ),
      loadDriveImages(deps.db, driveId),
      canStudentSeeNextSteps(deps.db, driveId, userId),
    ]);

    const nextSteps = canSeeNextSteps ? await loadDriveNextSteps(deps.db, driveId) : null;

    res.status(200).json({
      drive: {
        id: drive.id,
        title: drive.title,
        description: drive.description,
        location: drive.location,
        packageDetails: drive.package_details,
        driveEmail: drive.drive_email,
        driveDate: drive.drive_date,
        deadline: drive.deadline,
        maxArrears: drive.max_arrears,
        status: drive.status,
        registrationType: drive.registration_type,
        registrationUrl: drive.registration_url,
        companyLink: drive.company_link,
        noLinkProvided: drive.no_link_provided,
        cgpaNote: drive.cgpa_note,
        isOpen: drive.is_open,
        companyName: drive.company_name,
        companyWebsite: drive.company_website,
        applicationId: drive.application_id,
        applicationStatus: drive.application_status,
        shareConsent:
          drive.registration_type === 'company_form'
            ? Boolean(drive.form_share_consent)
            : Boolean(drive.share_consent),
        formStatus: drive.form_status ?? 'not_registered',
        formProofFileId: drive.form_proof_file_id,
        formRejectionReason: drive.form_rejection_reason,
        formSubmittedAt: drive.form_submitted_at,
        formReviewedAt: drive.form_reviewed_at,
        canResubmit: drive.can_resubmit,
        resubmitDeadline: drive.resubmit_deadline,
        rounds: roundsRes.rows.map((r) => ({
          id: r.id,
          roundNo: r.round_no,
          name: r.name,
          isFinal: r.is_final,
          outcome: r.outcome,
        })),
        attachments: attachmentsRes.rows.map((att) => ({
          id: att.id,
          fileName: att.file_name,
          fileId: att.file_id,
          downloadUrl: att.file_id ? `/api/files/${att.file_id}` : att.file_url,
        })),
        images,
        nextSteps,
      },
    });
  });

  // Applied drives: includes closed/past/cancelled drives with round-by-round progress.
  router.get('/applications', async (req, res) => {
    const userId = req.auth!.user.id;
    const pagination = parsePagination(req.query);

    const totalRes = await deps.db.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM applications WHERE student_id = $1',
      [userId],
    );

    const rowsRes = await deps.db.query<{
      application_id: string;
      drive_id: string;
      drive_title: string;
      company_name: string;
      location: string | null;
      package_details: string | null;
      drive_date: string;
      deadline: string;
      drive_status: string;
      registration_type: 'in_portal' | 'company_form';
      application_status: string;
      form_status: string | null;
      applied_at: string;
      updated_at: string;
      can_withdraw: boolean;
      can_reregister: boolean;
      rounds: Array<{ roundNo: number; name: string; isFinal: boolean; outcome: string | null }>;
    }>(
      `SELECT
         a.id::text AS application_id,
         d.id::text AS drive_id,
         d.title AS drive_title,
         c.name AS company_name,
         d.location,
         d.package_details,
         d.drive_date::text AS drive_date,
         d.deadline::text AS deadline,
         d.status::text AS drive_status,
         d.registration_type::text AS registration_type,
         a.status::text AS application_status,
         ft.form_status::text AS form_status,
         a.applied_at::text AS applied_at,
         a.updated_at::text AS updated_at,
         (a.status = 'registered' AND d.status = 'published' AND d.deleted_at IS NULL AND d.deadline >= now()) AS can_withdraw,
         (
           a.status = 'withdrawn'
           AND d.deleted_at IS NULL
           AND d.deadline >= now()
           AND EXISTS (SELECT 1 FROM eligible_drives e WHERE e.drive_id = d.id AND e.student_id = $1)
         ) AS can_reregister,
         COALESCE(
           (
             SELECT json_agg(
               json_build_object(
                 'roundNo', r.round_no,
                 'name', r.name,
                 'isFinal', r.is_final,
                 'outcome', rr.outcome::text
               ) ORDER BY r.round_no
             )
             FROM drive_rounds r
             LEFT JOIN round_results rr ON rr.round_id = r.id AND rr.application_id = a.id AND rr.deleted_at IS NULL
             WHERE r.drive_id = d.id AND r.deleted_at IS NULL
           ),
           '[]'::json
         ) AS rounds
       FROM applications a
       JOIN drives d ON d.id = a.drive_id
       JOIN companies c ON c.id = d.company_id
       LEFT JOIN drive_form_tracking ft ON ft.drive_id = d.id AND ft.student_id = $1
       WHERE a.student_id = $1
       ORDER BY a.updated_at DESC, a.id DESC
       LIMIT $2 OFFSET $3`,
      [userId, pagination.limit, pagination.offset],
    );

    res.status(200).json(
      buildPaginated(
        rowsRes.rows.map((r) => ({
          applicationId: r.application_id,
          driveId: r.drive_id,
          driveTitle: r.drive_title,
          companyName: r.company_name,
          location: r.location,
          packageDetails: r.package_details,
          driveDate: r.drive_date,
          deadline: r.deadline,
          driveStatus: r.drive_status,
          registrationType: r.registration_type,
          status: r.application_status,
          formStatus: r.form_status,
          appliedAt: r.applied_at,
          updatedAt: r.updated_at,
          canWithdraw: r.can_withdraw,
          canReregister: r.can_reregister,
          rounds: r.rounds,
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  router.post('/drives/:driveId/register', async (req, res) => {
    const userId = req.auth!.user.id;
    const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
    const shareConsent = req.body?.shareConsent === true;

    try {
      const result = await deps.db.withTransaction(async (client) => {
        const driveCheck = await client.query<{ registration_type: 'in_portal' | 'company_form' }>(
          'SELECT registration_type::text AS registration_type FROM drives WHERE id = $1 AND deleted_at IS NULL',
          [driveId],
        );
        if (!driveCheck.rows[0]) {
          throw new AppError(404, 'Drive not found.');
        }
        if (driveCheck.rows[0].registration_type === 'company_form') {
          throw new AppError(
            400,
            'This drive uses an external company form. Open the company link and upload your submission proof instead.',
          );
        }

        const existingRes = await client.query<{ id: string; status: string }>(
          'SELECT id::text AS id, status::text AS status FROM applications WHERE drive_id = $1 AND student_id = $2',
          [driveId, userId],
        );
        const existing = existingRes.rows[0];

        if (existing) {
          if (existing.status !== 'withdrawn') {
            throw new AppError(409, 'You are already registered for this drive.');
          }
          // Re-register by updating existing row (DB trigger checks eligibility & deadline).
          const updated = await client.query<{ id: string; status: string }>(
            `UPDATE applications
             SET status = 'registered',
                 share_consent = $2,
                 share_consent_at = CASE WHEN $2 THEN now() ELSE NULL END
             WHERE id = $1
             RETURNING id::text AS id, status::text AS status`,
            [existing.id, shareConsent],
          );
          await writeAuditLog(client, {
            actorId: userId,
            action: 'application.reregistered',
            details: { driveId, applicationId: existing.id, shareConsent },
          });
          return { application: updated.rows[0]!, reregistered: true };
        }

        const inserted = await client.query<{ id: string; status: string }>(
          `INSERT INTO applications (drive_id, student_id, share_consent, share_consent_at)
           VALUES ($1, $2, $3, CASE WHEN $3 THEN now() ELSE NULL END)
           RETURNING id::text AS id, status::text AS status`,
          [driveId, userId, shareConsent],
        );
        await writeAuditLog(client, {
          actorId: userId,
          action: 'application.registered',
          details: { driveId, applicationId: inserted.rows[0]!.id, shareConsent },
        });
        return { application: inserted.rows[0]!, reregistered: false };
      });

      res.status(result.reregistered ? 200 : 201).json({
        application: {
          id: result.application.id,
          driveId,
          status: result.application.status,
          shareConsent,
          reregistered: result.reregistered,
        },
      });
    } catch (err) {
      if (getPgErrorCode(err) === 'P0001') {
        throw new AppError(403, 'You are not eligible for this drive or registration has closed.');
      }
      if (getPgErrorCode(err) === '23505') {
        throw new AppError(409, 'You are already registered for this drive.');
      }
      throw err;
    }
  });

  // Allow student to update share consent for an existing application or company-form submission.
  router.patch('/drives/:driveId/consent', async (req, res) => {
    const userId = req.auth!.user.id;
    const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
    const schema = z.object({ shareConsent: z.boolean() }).strict();
    const input = schema.parse(req.body);

    await deps.db.withTransaction(async (client) => {
      const driveRes = await client.query<{ registration_type: 'in_portal' | 'company_form' }>(
        'SELECT registration_type::text AS registration_type FROM drives WHERE id = $1 AND deleted_at IS NULL',
        [driveId],
      );
      const drive = driveRes.rows[0];
      if (!drive) {
        throw new AppError(404, 'Drive not found.');
      }

      if (drive.registration_type === 'company_form') {
        const updated = await client.query(
          `UPDATE drive_form_tracking
           SET share_consent = $3,
               share_consent_at = CASE WHEN $3 THEN now() ELSE NULL END
           WHERE drive_id = $1 AND student_id = $2
           RETURNING id`,
          [driveId, userId, input.shareConsent],
        );
        if (!updated.rows[0]) {
          throw new AppError(404, 'No company form submission found for this drive.');
        }
      } else {
        const updated = await client.query(
          `UPDATE applications
           SET share_consent = $3,
               share_consent_at = CASE WHEN $3 THEN now() ELSE NULL END
           WHERE drive_id = $1 AND student_id = $2 AND status <> 'withdrawn'
           RETURNING id`,
          [driveId, userId, input.shareConsent],
        );
        if (!updated.rows[0]) {
          throw new AppError(404, 'No active application found for this drive.');
        }
      }
    });

    res.status(200).json({ shareConsent: input.shareConsent });
  });

  // Record that student opened the external company form link.
  // NEVER creates an applications row or counts as registering.
  router.post('/drives/:driveId/form-opened', async (req, res) => {
    const userId = req.auth!.user.id;
    const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');

    const status = await deps.db.withTransaction(async (client) => {
      const eligibleRes = await client.query<{ registration_type: 'in_portal' | 'company_form' }>(
        `SELECT d.registration_type::text AS registration_type
         FROM eligible_drives e
         JOIN drives d ON d.id = e.drive_id
         WHERE e.drive_id = $1 AND e.student_id = $2 AND d.deadline >= now()`,
        [driveId, userId],
      );
      const drive = eligibleRes.rows[0];
      if (!drive) {
        throw new AppError(403, 'You are not eligible for this drive or registration has closed.');
      }
      if (drive.registration_type !== 'company_form') {
        throw new AppError(400, 'This drive uses in-portal registration.');
      }

      const existing = await client.query<{ form_status: string }>(
        'SELECT form_status::text AS form_status FROM drive_form_tracking WHERE drive_id = $1 AND student_id = $2',
        [driveId, userId],
      );
      if (existing.rows[0]) {
        return existing.rows[0].form_status;
      }

      await client.query(
        `INSERT INTO drive_form_tracking (drive_id, student_id, form_status, link_opened_at)
         VALUES ($1, $2, 'link_opened', now())
         ON CONFLICT (drive_id, student_id) DO NOTHING`,
        [driveId, userId],
      );
      return 'link_opened';
    });

    res.status(200).json({ formStatus: status });
  });

  // Student submits proof screenshot (PNG, JPG, or PDF) after filling out company form.
  router.post(
    '/drives/:driveId/form-submitted',
    proofUpload.single('file'),
    async (req, res) => {
      const userId = req.auth!.user.id;
      const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
      const shareConsent =
        req.body?.shareConsent === true ||
        String(req.body?.shareConsent ?? '').toLowerCase() === 'true';

      const validated = validateUploadedFile({
        file: req.file,
        allowedTypes: ['png', 'jpeg', 'pdf'],
        maxBytes: deps.maxFormProofBytes,
        label: 'proof screenshot',
      });
      await assertFileIsClean({
        scanner: deps.virusScanner ?? createNoopVirusScanner(),
        buffer: req.file!.buffer,
        label: 'proof screenshot',
        db: deps.db,
        actorId: userId,
      });

      await deps.storage.put(validated.storageKey, req.file!.buffer);
      let oldProofKey: string | null = null;

      try {
        const result = await deps.db.withTransaction(async (client) => {
          const driveRes = await client.query<{
            registration_type: 'in_portal' | 'company_form';
            status: string;
            deadline: string;
            deadline_open: boolean;
            max_arrears: number | null;
          }>(
            `SELECT registration_type::text AS registration_type,
                    status::text AS status,
                    deadline::text AS deadline,
                    (status = 'published' AND deadline >= now()) AS deadline_open,
                    max_arrears
             FROM drives
             WHERE id = $1 AND deleted_at IS NULL`,
            [driveId],
          );
          const drive = driveRes.rows[0];
          if (!drive) {
            throw new AppError(404, 'Drive not found.');
          }
          if (drive.registration_type !== 'company_form') {
            throw new AppError(400, 'This drive uses in-portal registration.');
          }

          // Check basic eligibility (course, batch, arrears, active student).
          const eligBasic = await client.query(
            `SELECT 1
             FROM users u
             JOIN student_profiles s ON s.user_id = u.id
             JOIN drive_departments dd ON dd.drive_id = $1 AND dd.department_id = u.department_id
             JOIN drive_batches db ON db.drive_id = $1 AND db.batch_year = s.batch_year
             WHERE u.id = $2
               AND u.role = 'student'
               AND u.is_active
               AND u.deleted_at IS NULL
               AND ($3::int IS NULL OR s.arrears <= $3::int)`,
            [driveId, userId, drive.max_arrears],
          );
          if (!eligBasic.rows[0]) {
            throw new AppError(403, 'You are not eligible for this drive.');
          }

          const existingTrackRes = await client.query<{
            id: string;
            form_status: string;
            proof_file_id: string | null;
            old_storage_key: string | null;
            in_grace_window: boolean;
          }>(
            `SELECT ft.id::text AS id,
                    ft.form_status::text AS form_status,
                    ft.proof_file_id::text AS proof_file_id,
                    sf.storage_key AS old_storage_key,
                    (
                      ft.form_status = 'rejected'
                      AND ft.first_submitted_at IS NOT NULL
                      AND ft.first_submitted_at <= $3::timestamptz
                      AND ft.reviewed_at IS NOT NULL
                      AND ft.reviewed_at + interval '48 hours' >= now()
                    ) AS in_grace_window
             FROM drive_form_tracking ft
             LEFT JOIN stored_files sf ON sf.id = ft.proof_file_id
             WHERE ft.drive_id = $1 AND ft.student_id = $2
             FOR UPDATE OF ft`,
            [driveId, userId, drive.deadline],
          );
          const existingTrack = existingTrackRes.rows[0];
          const isResubmit = existingTrack?.form_status === 'rejected';

          if (!drive.deadline_open && !existingTrack?.in_grace_window) {
            throw new AppError(
              403,
              isResubmit
                ? 'Your 48-hour resubmission window has closed.'
                : 'Registration deadline has passed or this drive is closed.',
            );
          }

          if (existingTrack?.form_status === 'confirmed') {
            throw new AppError(409, 'Your submission has already been confirmed.');
          }

          const existingAppRes = await client.query<{ id: string; status: string }>(
            'SELECT id::text AS id, status::text AS status FROM applications WHERE drive_id = $1 AND student_id = $2',
            [driveId, userId],
          );
          const existingApp = existingAppRes.rows[0];

          if (existingApp) {
            if (existingApp.status === 'withdrawn') {
              if (!drive.deadline_open) {
                throw new AppError(403, 'Cannot re-register after the deadline.');
              }
              await client.query(
                `UPDATE applications
                 SET status = 'registered',
                     share_consent = $2,
                     share_consent_at = CASE WHEN $2 THEN now() ELSE NULL END
                 WHERE id = $1`,
                [existingApp.id, shareConsent],
              );
            } else {
              await client.query(
                `UPDATE applications
                 SET share_consent = $2,
                     share_consent_at = CASE WHEN $2 THEN now() ELSE NULL END
                 WHERE id = $1`,
                [existingApp.id, shareConsent],
              );
            }
          } else {
            await client.query(
              `INSERT INTO applications (drive_id, student_id, share_consent, share_consent_at)
               VALUES ($1, $2, $3, CASE WHEN $3 THEN now() ELSE NULL END)`,
              [driveId, userId, shareConsent],
            );
          }

          const fileRes = await client.query<{ id: string }>(
            `INSERT INTO stored_files (
               storage_key, original_name, mime_type, size_bytes, sha256,
               purpose, owner_id, drive_id
             )
             VALUES ($1, $2, $3, $4, $5, 'form_proof', $6, $7)
             RETURNING id::text AS id`,
            [
              validated.storageKey,
              validated.originalName,
              validated.mimeType,
              validated.sizeBytes,
              validated.sha256,
              userId,
              driveId,
            ],
          );
          const proofFileId = fileRes.rows[0]!.id;

          if (existingTrack) {
            oldProofKey = existingTrack.old_storage_key;
            await client.query(
              `UPDATE drive_form_tracking
               SET form_status = 'submitted',
                   first_submitted_at = COALESCE(first_submitted_at, now()),
                   submitted_at = now(),
                   proof_file_id = $2,
                   share_consent = $3,
                   share_consent_at = CASE WHEN $3 THEN now() ELSE NULL END,
                   reviewed_by = NULL,
                   reviewed_at = NULL,
                   rejection_reason = NULL,
                   confirmed_via = NULL
               WHERE id = $1`,
              [existingTrack.id, proofFileId, shareConsent],
            );
            if (existingTrack.proof_file_id) {
              await client.query('DELETE FROM stored_files WHERE id = $1', [
                existingTrack.proof_file_id,
              ]);
            }
          } else {
            await client.query(
              `INSERT INTO drive_form_tracking (
                 drive_id, student_id, form_status, first_submitted_at, submitted_at,
                 proof_file_id, share_consent, share_consent_at
               )
               VALUES ($1, $2, 'submitted', now(), now(), $3, $4, CASE WHEN $4 THEN now() ELSE NULL END)`,
              [driveId, userId, proofFileId, shareConsent],
            );
          }

          await writeAuditLog(client, {
            actorId: userId,
            action: isResubmit ? 'form.resubmitted' : 'form.submitted',
            details: { driveId, proofFileId, shareConsent },
          });

          return { formStatus: 'submitted' as const, proofFileId, shareConsent };
        });

        if (oldProofKey) {
          await deps.storage.delete(oldProofKey).catch(() => {});
        }
        res.status(200).json(result);
      } catch (err) {
        await deps.storage.delete(validated.storageKey).catch(() => {});
        throw err;
      }
    },
  );

  router.post('/drives/:driveId/withdraw', async (req, res) => {
    const userId = req.auth!.user.id;
    const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');

    try {
      const updated = await deps.db.withTransaction(async (client) => {
        const existingRes = await client.query<{ id: string; status: string }>(
          'SELECT id::text AS id, status::text AS status FROM applications WHERE drive_id = $1 AND student_id = $2',
          [driveId, userId],
        );
        const existing = existingRes.rows[0];
        if (!existing) {
          throw new AppError(404, 'Application not found for this drive.');
        }

        const result = await client.query<{ id: string; status: string }>(
          `UPDATE applications
           SET status = 'withdrawn'
           WHERE id = $1
           RETURNING id::text AS id, status::text AS status`,
          [existing.id],
        );
        await writeAuditLog(client, {
          actorId: userId,
          action: 'application.withdrawn',
          details: { driveId, applicationId: existing.id },
        });
        return result.rows[0]!;
      });

      res.status(200).json({
        application: {
          id: updated.id,
          driveId,
          status: updated.status,
        },
      });
    } catch (err) {
      if (getPgErrorCode(err) === 'P0001') {
        throw new AppError(400, 'Withdrawal is only allowed while registered before the deadline.');
      }
      throw err;
    }
  });

  return router;
}
