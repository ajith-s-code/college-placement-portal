import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { writeAuditLog } from '../auth/audit.js';
import type { DbClient, DbPool } from '../db/types.js';
import { requirePasswordChanged, requireRole } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import type { FileStorage } from '../storage/types.js';
import { validateUploadedFile } from '../storage/validate.js';
import {
  assertFileIsClean,
  createNoopVirusScanner,
  type VirusScanner,
} from '../storage/virusScan.js';
import { buildPaginated, parsePagination } from '../utils/pagination.js';
import { parseBigIntIdString, parsePositiveIntId } from '../utils/validation.js';

export interface PrepRouterDeps {
  db: DbPool;
  storage: FileStorage;
  virusScanner?: VirusScanner;
  maxPrepFileBytes: number;
}

interface PrepDepartmentSummary {
  id: number;
  name: string;
  stream: 'aided' | 'unaided';
}

const httpsUrlSchema = z
  .string()
  .trim()
  .url('Content URL must be a valid URL.')
  .refine((val) => val.toLowerCase().startsWith('https://'), {
    message: 'External preparation links must use https://.',
  });

const departmentIdsSchema = z.array(z.number().int().positive()).max(100);

const createPrepLinkSchema = z
  .object({
    title: z.string().trim().min(2).max(180),
    category: z.enum(['aptitude', 'technical', 'interview']),
    contentUrl: httpsUrlSchema,
    isAllCourses: z.boolean().default(true),
    departmentIds: departmentIdsSchema.default([]),
  })
  .strict()
  .refine((val) => val.isAllCourses || val.departmentIds.length > 0, {
    message: 'Select at least one course, or choose All courses.',
    path: ['departmentIds'],
  });

function parseFormBoolean(val: unknown): unknown {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const lower = val.trim().toLowerCase();
    if (lower === 'true' || lower === '1') return true;
    if (lower === 'false' || lower === '0') return false;
  }
  return val;
}

function parseFormDepartmentIds(val: unknown): unknown {
  if (val === undefined || val === null || val === '') return [];
  if (Array.isArray(val)) return val.map((v) => Number(v));
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        return Array.isArray(parsed) ? parsed.map((v) => Number(v)) : parsed;
      } catch {
        return trimmed;
      }
    }
    return trimmed
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => Number(part));
  }
  return val;
}

const createPrepFileMetaSchema = z
  .object({
    title: z.string().trim().min(2).max(180),
    category: z.enum(['aptitude', 'technical', 'interview']),
    isAllCourses: z.preprocess(parseFormBoolean, z.boolean()).default(true),
    departmentIds: z.preprocess(parseFormDepartmentIds, departmentIdsSchema).default([]),
  })
  .strict()
  .refine((val) => val.isAllCourses || val.departmentIds.length > 0, {
    message: 'Select at least one course, or choose All courses.',
    path: ['departmentIds'],
  });

const updatePrepSchema = z
  .object({
    title: z.string().trim().min(2).max(180).optional(),
    category: z.enum(['aptitude', 'technical', 'interview']).optional(),
    contentUrl: httpsUrlSchema.optional(),
    isAllCourses: z.boolean().optional(),
    departmentIds: departmentIdsSchema.optional(),
  })
  .strict()
  .refine(
    (val) =>
      val.title !== undefined ||
      val.category !== undefined ||
      val.contentUrl !== undefined ||
      val.isAllCourses !== undefined ||
      val.departmentIds !== undefined,
    { message: 'Provide at least one field to update.' },
  );

async function resolveValidDepartmentIds(
  client: DbClient,
  departmentIds: number[],
): Promise<PrepDepartmentSummary[]> {
  const uniqueIds = Array.from(new Set(departmentIds));
  if (uniqueIds.length === 0) return [];
  const res = await client.query<{
    id: number;
    name: string;
    stream: 'aided' | 'unaided';
  }>(
    `SELECT id, name, stream::text AS stream
     FROM departments
     WHERE id = ANY($1::int[]) AND deleted_at IS NULL
     ORDER BY stream ASC, name ASC`,
    [uniqueIds],
  );
  if (res.rows.length !== uniqueIds.length) {
    throw new AppError(400, 'One or more selected courses do not exist or have been removed.');
  }
  return res.rows;
}

async function fetchDepartmentsByMaterialIds(
  db: Pick<DbPool, 'query'>,
  materialIds: string[],
): Promise<Map<string, PrepDepartmentSummary[]>> {
  const map = new Map<string, PrepDepartmentSummary[]>();
  if (materialIds.length === 0) return map;
  const res = await db.query<{
    prep_material_id: string;
    id: number;
    name: string;
    stream: 'aided' | 'unaided';
  }>(
    `SELECT
       pmd.prep_material_id::text AS prep_material_id,
       d.id,
       d.name,
       d.stream::text AS stream
     FROM prep_material_departments pmd
     JOIN departments d ON d.id = pmd.department_id AND d.deleted_at IS NULL
     WHERE pmd.prep_material_id = ANY($1::bigint[])
     ORDER BY d.stream ASC, d.name ASC`,
    [materialIds],
  );
  for (const row of res.rows) {
    const list = map.get(row.prep_material_id) ?? [];
    list.push({ id: row.id, name: row.name, stream: row.stream });
    map.set(row.prep_material_id, list);
  }
  return map;
}

export function createPrepRouter(deps: PrepRouterDeps): Router {
  const router = Router();
  router.use(requirePasswordChanged);

  const fileUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: deps.maxPrepFileBytes, files: 1 },
  });

  // List & search preparation materials.
  // Students and Staff Coordinators see only "All courses" materials plus those assigned to their own course.
  // Officers and Super Admins see all materials and can optionally filter by courseId.
  router.get('/', async (req, res) => {
    const authUser = req.auth!.user;
    const pagination = parsePagination(req.query);
    const category =
      req.query.category === 'aptitude' ||
      req.query.category === 'technical' ||
      req.query.category === 'interview'
        ? req.query.category
        : null;
    const search =
      typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim() : null;

    const conditions: string[] = ['p.deleted_at IS NULL'];
    const values: unknown[] = [];

    if (authUser.role === 'student' || authUser.role === 'coordinator') {
      if (authUser.departmentId === null) {
        conditions.push('p.is_all_courses = TRUE');
      } else {
        values.push(authUser.departmentId);
        conditions.push(
          `(p.is_all_courses = TRUE OR EXISTS (
            SELECT 1 FROM prep_material_departments pmd
            WHERE pmd.prep_material_id = p.id AND pmd.department_id = $${values.length}
          ))`,
        );
      }
    } else if (typeof req.query.courseId === 'string' && req.query.courseId.trim()) {
      const courseId = parsePositiveIntId(req.query.courseId.trim(), 'course ID');
      values.push(courseId);
      conditions.push(
        `(p.is_all_courses = TRUE OR EXISTS (
          SELECT 1 FROM prep_material_departments pmd
          WHERE pmd.prep_material_id = p.id AND pmd.department_id = $${values.length}
        ))`,
      );
    }

    if (category) {
      values.push(category);
      conditions.push(`p.category = $${values.length}::prep_category`);
    }
    if (search) {
      values.push(`%${search}%`);
      conditions.push(`p.title ILIKE $${values.length}`);
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    const totalRes = await deps.db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM prep_materials p ${whereClause}`,
      values,
    );

    values.push(pagination.limit, pagination.offset);
    const rowsRes = await deps.db.query<{
      id: string;
      title: string;
      category: 'aptitude' | 'technical' | 'interview';
      content_url: string;
      file_id: string | null;
      is_all_courses: boolean;
      created_at: string;
    }>(
      `SELECT
         p.id::text AS id,
         p.title,
         p.category::text AS category,
         p.content_url,
         p.file_id::text AS file_id,
         p.is_all_courses,
         p.created_at::text AS created_at
       FROM prep_materials p
       ${whereClause}
       ORDER BY
         p.is_all_courses ASC,
         CASE p.category
           WHEN 'aptitude' THEN 1
           WHEN 'technical' THEN 2
           WHEN 'interview' THEN 3
           ELSE 4
         END ASC,
         lower(p.title) ASC,
         p.id ASC
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );

    const deptMap = await fetchDepartmentsByMaterialIds(
      deps.db,
      rowsRes.rows.filter((r) => !r.is_all_courses).map((r) => r.id),
    );

    res.status(200).json(
      buildPaginated(
        rowsRes.rows.map((r) => ({
          id: r.id,
          title: r.title,
          category: r.category,
          contentUrl: r.file_id ? `/api/files/${r.file_id}` : r.content_url,
          fileId: r.file_id,
          isFile: r.file_id !== null,
          isAllCourses: r.is_all_courses,
          departments: r.is_all_courses ? [] : (deptMap.get(r.id) ?? []),
          createdAt: r.created_at,
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  router.get('/:id', async (req, res) => {
    const authUser = req.auth!.user;
    const id = parseBigIntIdString(req.params.id, 'material ID');
    const rowRes = await deps.db.query<{
      id: string;
      title: string;
      category: 'aptitude' | 'technical' | 'interview';
      content_url: string;
      file_id: string | null;
      is_all_courses: boolean;
      created_at: string;
    }>(
      `SELECT
         id::text AS id,
         title,
         category::text AS category,
         content_url,
         file_id::text AS file_id,
         is_all_courses,
         created_at::text AS created_at
       FROM prep_materials
       WHERE id = $1 AND deleted_at IS NULL`,
      [id],
    );
    const r = rowRes.rows[0];
    if (!r) {
      throw new AppError(404, 'Preparation material not found.');
    }

    const deptMap = r.is_all_courses
      ? new Map<string, PrepDepartmentSummary[]>()
      : await fetchDepartmentsByMaterialIds(deps.db, [r.id]);
    const departments = r.is_all_courses ? [] : (deptMap.get(r.id) ?? []);

    if (
      (authUser.role === 'student' || authUser.role === 'coordinator') &&
      !r.is_all_courses
    ) {
      const allowed =
        authUser.departmentId !== null &&
        departments.some((d) => d.id === authUser.departmentId);
      if (!allowed) {
        throw new AppError(403, 'You do not have permission to view this preparation material.');
      }
    }

    res.status(200).json({
      material: {
        id: r.id,
        title: r.title,
        category: r.category,
        contentUrl: r.file_id ? `/api/files/${r.file_id}` : r.content_url,
        fileId: r.file_id,
        isFile: r.file_id !== null,
        isAllCourses: r.is_all_courses,
        departments,
        createdAt: r.created_at,
      },
    });
  });

  // Officer or Super Admin: create external HTTPS link material
  router.post('/', requireRole('admin', 'super_admin'), async (req, res) => {
    const input = createPrepLinkSchema.parse(req.body);

    const created = await deps.db.withTransaction(async (client) => {
      const assignedDepts = input.isAllCourses
        ? []
        : await resolveValidDepartmentIds(client, input.departmentIds);

      const insertRes = await client.query<{
        id: string;
        title: string;
        category: 'aptitude' | 'technical' | 'interview';
        content_url: string;
        is_all_courses: boolean;
        created_at: string;
      }>(
        `INSERT INTO prep_materials (title, category, content_url, is_all_courses, uploaded_by)
         VALUES ($1, $2::prep_category, $3, $4, $5)
         RETURNING id::text AS id, title, category::text AS category, content_url, is_all_courses, created_at::text AS created_at`,
        [input.title, input.category, input.contentUrl, input.isAllCourses, req.auth!.user.id],
      );
      const row = insertRes.rows[0]!;

      for (const dept of assignedDepts) {
        await client.query(
          `INSERT INTO prep_material_departments (prep_material_id, department_id)
           VALUES ($1, $2)
           ON CONFLICT DO NOTHING`,
          [row.id, dept.id],
        );
      }

      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: 'prep.created',
        details: {
          materialId: row.id,
          category: row.category,
          type: 'link',
          isAllCourses: row.is_all_courses,
          departmentIds: assignedDepts.map((d) => d.id),
        },
      });
      return { ...row, departments: assignedDepts };
    });

    res.status(201).json({
      material: {
        id: created.id,
        title: created.title,
        category: created.category,
        contentUrl: created.content_url,
        fileId: null,
        isFile: false,
        isAllCourses: created.is_all_courses,
        departments: created.departments,
        createdAt: created.created_at,
      },
    });
  });

  // Officer or Super Admin: upload preparation file (PDF, PNG, JPEG, DOCX, XLSX)
  router.post(
    '/upload',
    requireRole('admin', 'super_admin'),
    fileUpload.single('file'),
    async (req, res) => {
      const meta = createPrepFileMetaSchema.parse(req.body);
      const validated = validateUploadedFile({
        file: req.file,
        allowedTypes: ['pdf', 'png', 'jpeg', 'docx', 'xlsx'],
        maxBytes: deps.maxPrepFileBytes,
        label: 'preparation material',
      });
      await assertFileIsClean({
        scanner: deps.virusScanner ?? createNoopVirusScanner(),
        buffer: req.file!.buffer,
        label: 'preparation material',
        db: deps.db,
        actorId: req.auth!.user.id,
      });

      await deps.storage.put(validated.storageKey, req.file!.buffer);

      try {
        const created = await deps.db.withTransaction(async (client) => {
          const assignedDepts = meta.isAllCourses
            ? []
            : await resolveValidDepartmentIds(client, meta.departmentIds);

          const fileRes = await client.query<{ id: string }>(
            `INSERT INTO stored_files (
               storage_key, original_name, mime_type, size_bytes, sha256,
               purpose, owner_id, drive_id
             )
             VALUES ($1, $2, $3, $4, $5, 'prep_material', $6, NULL)
             RETURNING id::text AS id`,
            [
              validated.storageKey,
              validated.originalName,
              validated.mimeType,
              validated.sizeBytes,
              validated.sha256,
              req.auth!.user.id,
            ],
          );
          const fileId = fileRes.rows[0]!.id;

          const insertRes = await client.query<{
            id: string;
            title: string;
            category: 'aptitude' | 'technical' | 'interview';
            is_all_courses: boolean;
            created_at: string;
          }>(
            `INSERT INTO prep_materials (title, category, content_url, file_id, is_all_courses, uploaded_by)
             VALUES ($1, $2::prep_category, $3, $4, $5, $6)
             RETURNING id::text AS id, title, category::text AS category, is_all_courses, created_at::text AS created_at`,
            [
              meta.title,
              meta.category,
              `/api/files/${fileId}`,
              fileId,
              meta.isAllCourses,
              req.auth!.user.id,
            ],
          );
          const row = insertRes.rows[0]!;

          for (const dept of assignedDepts) {
            await client.query(
              `INSERT INTO prep_material_departments (prep_material_id, department_id)
               VALUES ($1, $2)
               ON CONFLICT DO NOTHING`,
              [row.id, dept.id],
            );
          }

          await writeAuditLog(client, {
            actorId: req.auth!.user.id,
            action: 'prep.created',
            details: {
              materialId: row.id,
              category: row.category,
              type: 'file',
              fileId,
              isAllCourses: row.is_all_courses,
              departmentIds: assignedDepts.map((d) => d.id),
            },
          });
          return { ...row, fileId, departments: assignedDepts };
        });

        res.status(201).json({
          material: {
            id: created.id,
            title: created.title,
            category: created.category,
            contentUrl: `/api/files/${created.fileId}`,
            fileId: created.fileId,
            isFile: true,
            isAllCourses: created.is_all_courses,
            departments: created.departments,
            createdAt: created.created_at,
          },
        });
      } catch (err) {
        await deps.storage.delete(validated.storageKey);
        throw err;
      }
    },
  );

  router.patch('/:id', requireRole('admin', 'super_admin'), async (req, res) => {
    const id = parseBigIntIdString(req.params.id, 'material ID');
    const input = updatePrepSchema.parse(req.body);

    const updated = await deps.db.withTransaction(async (client) => {
      const existingRes = await client.query<{
        id: string;
        title: string;
        category: 'aptitude' | 'technical' | 'interview';
        content_url: string;
        file_id: string | null;
        is_all_courses: boolean;
      }>(
        `SELECT id::text AS id, title, category::text AS category, content_url, file_id::text AS file_id, is_all_courses
         FROM prep_materials WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
        [id],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'Preparation material not found.');
      }
      if (input.contentUrl !== undefined && existing.file_id !== null) {
        throw new AppError(400, 'Cannot replace an uploaded file material with an external URL.');
      }

      const nextTitle = input.title ?? existing.title;
      const nextCategory = input.category ?? existing.category;
      const nextUrl = input.contentUrl ?? existing.content_url;
      const nextIsAllCourses = input.isAllCourses ?? existing.is_all_courses;

      let nextDepartments: PrepDepartmentSummary[] = [];
      if (nextIsAllCourses) {
        await client.query(
          'DELETE FROM prep_material_departments WHERE prep_material_id = $1',
          [id],
        );
      } else {
        if (input.departmentIds !== undefined) {
          if (input.departmentIds.length === 0) {
            throw new AppError(400, 'Select at least one course, or choose All courses.');
          }
          nextDepartments = await resolveValidDepartmentIds(client, input.departmentIds);
          await client.query(
            'DELETE FROM prep_material_departments WHERE prep_material_id = $1',
            [id],
          );
          for (const dept of nextDepartments) {
            await client.query(
              `INSERT INTO prep_material_departments (prep_material_id, department_id)
               VALUES ($1, $2)
               ON CONFLICT DO NOTHING`,
              [id, dept.id],
            );
          }
        } else {
          const existingDeptsRes = await client.query<{
            id: number;
            name: string;
            stream: 'aided' | 'unaided';
          }>(
            `SELECT d.id, d.name, d.stream::text AS stream
             FROM prep_material_departments pmd
             JOIN departments d ON d.id = pmd.department_id AND d.deleted_at IS NULL
             WHERE pmd.prep_material_id = $1
             ORDER BY d.stream ASC, d.name ASC`,
            [id],
          );
          if (existingDeptsRes.rows.length === 0) {
            throw new AppError(400, 'Select at least one course, or choose All courses.');
          }
          nextDepartments = existingDeptsRes.rows;
        }
      }

      await client.query(
        `UPDATE prep_materials
         SET title = $2, category = $3::prep_category, content_url = $4, is_all_courses = $5
         WHERE id = $1`,
        [id, nextTitle, nextCategory, nextUrl, nextIsAllCourses],
      );
      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: 'prep.updated',
        details: {
          materialId: id,
          category: nextCategory,
          isAllCourses: nextIsAllCourses,
          departmentIds: nextDepartments.map((d) => d.id),
        },
      });

      return {
        id,
        title: nextTitle,
        category: nextCategory,
        contentUrl: existing.file_id ? `/api/files/${existing.file_id}` : nextUrl,
        fileId: existing.file_id,
        isFile: existing.file_id !== null,
        isAllCourses: nextIsAllCourses,
        departments: nextDepartments,
      };
    });

    res.status(200).json({ material: updated });
  });

  router.delete('/:id', requireRole('admin', 'super_admin'), async (req, res) => {
    const id = parseBigIntIdString(req.params.id, 'material ID');

    await deps.db.withTransaction(async (client) => {
      const existingRes = await client.query<{ title: string }>(
        'SELECT title FROM prep_materials WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
        [id],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'Preparation material not found.');
      }

      // Soft-delete so history and stored file records remain intact.
      await client.query('UPDATE prep_materials SET deleted_at = now() WHERE id = $1', [id]);

      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: 'prep.deleted',
        details: { materialId: id, title: existing.title },
      });
    });

    res.status(200).json({ message: 'Preparation material deleted.' });
  });

  return router;
}
