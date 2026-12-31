import { Router } from 'express';
import type { DbPool } from '../db/types.js';
import { canStudentSeeNextSteps } from '../drives/nextSteps.js';
import { requirePasswordChanged } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import type { FileStorage } from '../storage/types.js';
import { sanitizeOriginalFilename } from '../storage/validate.js';
import { parseUuid } from '../utils/validation.js';

export interface FilesRouterDeps {
  db: DbPool;
  storage: FileStorage;
}

export function createFilesRouter(deps: FilesRouterDeps): Router {
  const router = Router();

  router.get('/:id', requirePasswordChanged, async (req, res) => {
    const fileId = parseUuid(req.params.id, 'file ID');
    const authUser = req.auth!.user;

    const fileRes = await deps.db.query<{
      id: string;
      storage_key: string;
      original_name: string;
      mime_type: string;
      size_bytes: string;
      purpose:
        | 'student_resume'
        | 'drive_attachment'
        | 'prep_material'
        | 'form_proof'
        | 'drive_image'
        | 'next_step_image';
      owner_id: string;
      drive_id: string | null;
    }>(
      `SELECT
         id::text AS id,
         storage_key,
         original_name,
         mime_type,
         size_bytes::text AS size_bytes,
         purpose::text AS purpose,
         owner_id::text AS owner_id,
         drive_id::text AS drive_id
       FROM stored_files
       WHERE id = $1`,
      [fileId],
    );

    const file = fileRes.rows[0];
    if (!file) {
      throw new AppError(404, 'File not found.');
    }

    // Strict server-side visibility checks per file purpose.
    if (file.purpose === 'student_resume') {
      const isOwnerStudent = authUser.role === 'student' && authUser.id === file.owner_id;
      const isOfficerOrAdmin = authUser.role === 'admin' || authUser.role === 'super_admin';
      if (!isOwnerStudent && !isOfficerOrAdmin) {
        throw new AppError(403, 'You do not have permission to download this resume.');
      }
    } else if (file.purpose === 'form_proof') {
      const isOwnerStudent = authUser.role === 'student' && authUser.id === file.owner_id;
      const isOfficerOrAdmin = authUser.role === 'admin' || authUser.role === 'super_admin';
      if (!isOwnerStudent && !isOfficerOrAdmin) {
        throw new AppError(403, 'You do not have permission to view this submission screenshot.');
      }
    } else if (file.purpose === 'drive_attachment' || file.purpose === 'drive_image') {
      if (!file.drive_id) {
        throw new AppError(403, 'You do not have permission to download this file.');
      }
      if (authUser.role === 'admin' || authUser.role === 'super_admin') {
        // Officers and Super Admins can download any drive attachment or image.
      } else if (authUser.role === 'coordinator') {
        const deptCheck = await deps.db.query(
          `SELECT 1 FROM drive_departments
           WHERE drive_id = $1 AND department_id = $2`,
          [file.drive_id, authUser.departmentId],
        );
        if (!deptCheck.rows[0]) {
          throw new AppError(403, 'You do not have permission to view this file.');
        }
      } else if (authUser.role === 'student') {
        const studentCheck = await deps.db.query(
          `SELECT 1
           WHERE EXISTS (
             SELECT 1 FROM eligible_drives e WHERE e.drive_id = $1 AND e.student_id = $2
           )
           OR EXISTS (
             SELECT 1 FROM applications a WHERE a.drive_id = $1 AND a.student_id = $2
           )
           OR EXISTS (
             SELECT 1 FROM drive_form_tracking ft WHERE ft.drive_id = $1 AND ft.student_id = $2
           )`,
          [file.drive_id, authUser.id],
        );
        if (!studentCheck.rows[0]) {
          throw new AppError(403, 'You do not have permission to view this file.');
        }
      } else {
        throw new AppError(403, 'You do not have permission to view this file.');
      }
    } else if (file.purpose === 'next_step_image') {
      if (!file.drive_id) {
        throw new AppError(403, 'You do not have permission to view this image.');
      }
      if (authUser.role === 'admin' || authUser.role === 'super_admin') {
        // Officers and Super Admins can view any Next steps image.
      } else if (authUser.role === 'coordinator') {
        const deptCheck = await deps.db.query(
          `SELECT 1 FROM drive_departments dd
           JOIN drives d ON d.id = dd.drive_id
           WHERE dd.drive_id = $1 AND dd.department_id = $2 AND d.status <> 'draft' AND d.deleted_at IS NULL`,
          [file.drive_id, authUser.departmentId],
        );
        if (!deptCheck.rows[0]) {
          throw new AppError(403, 'You do not have permission to view this image.');
        }
      } else if (authUser.role === 'student') {
        const allowed = await canStudentSeeNextSteps(deps.db, file.drive_id, authUser.id);
        if (!allowed) {
          throw new AppError(403, 'You do not have permission to view this image.');
        }
      } else {
        throw new AppError(403, 'You do not have permission to view this image.');
      }
    } else if (file.purpose === 'prep_material') {
      if (authUser.role === 'admin' || authUser.role === 'super_admin') {
        // Officers and Super Admins can download any preparation file.
      } else if (authUser.role === 'student' || authUser.role === 'coordinator') {
        const prepRes = await deps.db.query<{
          id: string;
          is_all_courses: boolean;
          allowed_for_dept: boolean;
        }>(
          `SELECT
             p.id::text AS id,
             p.is_all_courses,
             (
               p.is_all_courses = TRUE
               OR (
                 $2::int IS NOT NULL
                 AND EXISTS (
                   SELECT 1 FROM prep_material_departments pmd
                   WHERE pmd.prep_material_id = p.id AND pmd.department_id = $2::int
                 )
               )
             ) AS allowed_for_dept
           FROM prep_materials p
           WHERE p.file_id = $1 AND p.deleted_at IS NULL
           LIMIT 1`,
          [file.id, authUser.departmentId],
        );
        const prep = prepRes.rows[0];
        if (!prep) {
          throw new AppError(404, 'Preparation file not found.');
        }
        if (!prep.allowed_for_dept) {
          throw new AppError(403, 'You do not have permission to download this preparation file.');
        }
      } else {
        throw new AppError(403, 'You do not have permission to download this file.');
      }
    } else {
      throw new AppError(403, 'You do not have permission to download this file.');
    }

    const exists = await deps.storage.exists(file.storage_key);
    if (!exists) {
      throw new AppError(404, 'File is currently unavailable.');
    }

    const stream = await deps.storage.getStream(file.storage_key);
    const safeName = sanitizeOriginalFilename(file.original_name);
    const allowInline =
      req.query.inline === '1' &&
      ((file.purpose === 'student_resume' && file.mime_type === 'application/pdf') ||
        ((file.purpose === 'form_proof' ||
          file.purpose === 'drive_image' ||
          file.purpose === 'next_step_image') &&
          ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'].includes(file.mime_type)));

    res.setHeader('Content-Type', file.mime_type);
    res.setHeader('Content-Length', file.size_bytes);
    res.setHeader(
      'Content-Disposition',
      `${allowInline ? 'inline' : 'attachment'}; filename="${safeName}"`,
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');

    stream.on('error', () => {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to read file.' });
      } else {
        res.destroy();
      }
    });
    stream.pipe(res);
  });

  return router;
}
