import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { writeAuditLog } from '../auth/audit.js';
import type { DbPool } from '../db/types.js';
import { requirePasswordChanged, requireRole } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import type { FileStorage } from '../storage/types.js';
import { validateUploadedFile } from '../storage/validate.js';
import { buildPaginated, parsePagination } from '../utils/pagination.js';
import { getPgErrorCode, parseBigIntIdString } from '../utils/validation.js';

export interface StudentRouterDeps {
  db: DbPool;
  storage: FileStorage;
  maxResumeBytes: number;
}

// Strict schema: rejects any attempt to modify department, batch, CGPA, arrears, register_no, or role.
const updateProfileSchema = z
  .object({
    name: z.string().trim().min(2, 'Name must be at least 2 characters.').max(120),
  })
  .strict();

export function createStudentRouter(deps: StudentRouterDeps): Router {
  const router = Router();
  router.use(requirePasswordChanged, requireRole('student'));

  const resumeUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: deps.maxResumeBytes, files: 1 },
  });

  router.get('/profile', async (req, res) => {
    const userId = req.auth!.user.id;
    const profileRes = await deps.db.query<{
      id: string;
      name: string;
      email: string;
      register_no: string;
      batch_year: number;
      cgpa: string;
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
        cgpa: Number(p.cgpa),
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
      const result = await client.query<{ id: string; name: string }>(
        'UPDATE users SET name = $2 WHERE id = $1 RETURNING id::text AS id, name',
        [userId, input.name],
      );
      await writeAuditLog(client, {
        actorId: userId,
        action: 'student.profile_updated',
        details: { fields: ['name'] },
      });
      return result.rows[0]!;
    });

    res.status(200).json({ profile: { id: updated.id, name: updated.name } });
  });

  router.post('/profile/resume', resumeUpload.single('file'), async (req, res) => {
    const userId = req.auth!.user.id;
    const validated = validateUploadedFile({
      file: req.file,
      allowedTypes: ['pdf'],
      maxBytes: deps.maxResumeBytes,
      label: 'resume',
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
      min_cgpa: string;
      max_arrears: number | null;
      application_id: string | null;
      application_status: string | null;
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
         d.min_cgpa::text AS min_cgpa,
         d.max_arrears,
         a.id::text AS application_id,
         a.status::text AS application_status,
         (SELECT count(*)::text FROM drive_rounds r WHERE r.drive_id = d.id) AS round_count
       FROM eligible_drives e
       JOIN drives d ON d.id = e.drive_id
       JOIN companies c ON c.id = d.company_id
       LEFT JOIN applications a ON a.drive_id = d.id AND a.student_id = $1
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
          minCgpa: Number(r.min_cgpa),
          maxArrears: r.max_arrears,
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
      min_cgpa: string;
      max_arrears: number | null;
      status: string;
      company_name: string;
      company_website: string | null;
      is_open: boolean;
      application_id: string | null;
      application_status: string | null;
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
         d.min_cgpa::text AS min_cgpa,
         d.max_arrears,
         d.status::text AS status,
         c.name AS company_name,
         c.website AS company_website,
         (d.status = 'published' AND d.deadline >= now()) AS is_open,
         a.id::text AS application_id,
         a.status::text AS application_status
       FROM drives d
       JOIN companies c ON c.id = d.company_id
       LEFT JOIN applications a ON a.drive_id = d.id AND a.student_id = $2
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
       LEFT JOIN round_results rr ON rr.round_id = r.id AND rr.application_id = a.id
       WHERE r.drive_id = $1
       ORDER BY r.round_no ASC`,
      [driveId, userId],
    );

    const attachmentsRes = await deps.db.query<{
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
    );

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
        minCgpa: Number(drive.min_cgpa),
        maxArrears: drive.max_arrears,
        status: drive.status,
        isOpen: drive.is_open,
        companyName: drive.company_name,
        companyWebsite: drive.company_website,
        applicationId: drive.application_id,
        applicationStatus: drive.application_status,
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
      application_status: string;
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
         a.status::text AS application_status,
         a.applied_at::text AS applied_at,
         a.updated_at::text AS updated_at,
         (a.status = 'registered' AND d.status = 'published' AND d.deadline >= now()) AS can_withdraw,
         (
           a.status = 'withdrawn'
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
             LEFT JOIN round_results rr ON rr.round_id = r.id AND rr.application_id = a.id
             WHERE r.drive_id = d.id
           ),
           '[]'::json
         ) AS rounds
       FROM applications a
       JOIN drives d ON d.id = a.drive_id
       JOIN companies c ON c.id = d.company_id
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
          status: r.application_status,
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

    try {
      const result = await deps.db.withTransaction(async (client) => {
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
             SET status = 'registered'
             WHERE id = $1
             RETURNING id::text AS id, status::text AS status`,
            [existing.id],
          );
          await writeAuditLog(client, {
            actorId: userId,
            action: 'application.reregistered',
            details: { driveId, applicationId: existing.id },
          });
          return { application: updated.rows[0]!, reregistered: true };
        }

        const inserted = await client.query<{ id: string; status: string }>(
          `INSERT INTO applications (drive_id, student_id)
           VALUES ($1, $2)
           RETURNING id::text AS id, status::text AS status`,
          [driveId, userId],
        );
        await writeAuditLog(client, {
          actorId: userId,
          action: 'application.registered',
          details: { driveId, applicationId: inserted.rows[0]!.id },
        });
        return { application: inserted.rows[0]!, reregistered: false };
      });

      res.status(result.reregistered ? 200 : 201).json({
        application: {
          id: result.application.id,
          driveId,
          status: result.application.status,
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
