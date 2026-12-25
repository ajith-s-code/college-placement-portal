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
import { parseBigIntIdString } from '../utils/validation.js';

export interface PrepRouterDeps {
  db: DbPool;
  storage: FileStorage;
  maxPrepFileBytes: number;
}

const httpsUrlSchema = z
  .string()
  .trim()
  .url('Content URL must be a valid URL.')
  .refine((val) => val.toLowerCase().startsWith('https://'), {
    message: 'External preparation links must use https://.',
  });

const createPrepLinkSchema = z
  .object({
    title: z.string().trim().min(2).max(180),
    category: z.enum(['aptitude', 'technical', 'interview']),
    contentUrl: httpsUrlSchema,
  })
  .strict();

const createPrepFileMetaSchema = z
  .object({
    title: z.string().trim().min(2).max(180),
    category: z.enum(['aptitude', 'technical', 'interview']),
  })
  .strict();

const updatePrepSchema = z
  .object({
    title: z.string().trim().min(2).max(180).optional(),
    category: z.enum(['aptitude', 'technical', 'interview']).optional(),
    contentUrl: httpsUrlSchema.optional(),
  })
  .strict()
  .refine(
    (val) => val.title !== undefined || val.category !== undefined || val.contentUrl !== undefined,
    { message: 'Provide at least one field to update.' },
  );

export function createPrepRouter(deps: PrepRouterDeps): Router {
  const router = Router();
  router.use(requirePasswordChanged);

  const fileUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: deps.maxPrepFileBytes, files: 1 },
  });

  // List & search preparation materials (all authenticated roles)
  router.get('/', async (req, res) => {
    const pagination = parsePagination(req.query);
    const category =
      req.query.category === 'aptitude' ||
      req.query.category === 'technical' ||
      req.query.category === 'interview'
        ? req.query.category
        : null;
    const search =
      typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim() : null;

    const conditions: string[] = [];
    const values: unknown[] = [];
    if (category) {
      values.push(category);
      conditions.push(`p.category = $${values.length}::prep_category`);
    }
    if (search) {
      values.push(`%${search}%`);
      conditions.push(`p.title ILIKE $${values.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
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
      created_at: string;
    }>(
      `SELECT
         p.id::text AS id,
         p.title,
         p.category::text AS category,
         p.content_url,
         p.file_id::text AS file_id,
         p.created_at::text AS created_at
       FROM prep_materials p
       ${whereClause}
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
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
          createdAt: r.created_at,
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  router.get('/:id', async (req, res) => {
    const id = parseBigIntIdString(req.params.id, 'material ID');
    const rowRes = await deps.db.query<{
      id: string;
      title: string;
      category: 'aptitude' | 'technical' | 'interview';
      content_url: string;
      file_id: string | null;
      created_at: string;
    }>(
      `SELECT
         id::text AS id,
         title,
         category::text AS category,
         content_url,
         file_id::text AS file_id,
         created_at::text AS created_at
       FROM prep_materials
       WHERE id = $1`,
      [id],
    );
    const r = rowRes.rows[0];
    if (!r) {
      throw new AppError(404, 'Preparation material not found.');
    }

    res.status(200).json({
      material: {
        id: r.id,
        title: r.title,
        category: r.category,
        contentUrl: r.file_id ? `/api/files/${r.file_id}` : r.content_url,
        fileId: r.file_id,
        isFile: r.file_id !== null,
        createdAt: r.created_at,
      },
    });
  });

  // Officer only: create external HTTPS link material
  router.post('/', requireRole('admin'), async (req, res) => {
    const input = createPrepLinkSchema.parse(req.body);

    const created = await deps.db.withTransaction(async (client) => {
      const insertRes = await client.query<{
        id: string;
        title: string;
        category: 'aptitude' | 'technical' | 'interview';
        content_url: string;
        created_at: string;
      }>(
        `INSERT INTO prep_materials (title, category, content_url, uploaded_by)
         VALUES ($1, $2::prep_category, $3, $4)
         RETURNING id::text AS id, title, category::text AS category, content_url, created_at::text AS created_at`,
        [input.title, input.category, input.contentUrl, req.auth!.user.id],
      );
      const row = insertRes.rows[0]!;
      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: 'prep.created',
        details: { materialId: row.id, category: row.category, type: 'link' },
      });
      return row;
    });

    res.status(201).json({
      material: {
        id: created.id,
        title: created.title,
        category: created.category,
        contentUrl: created.content_url,
        fileId: null,
        isFile: false,
        createdAt: created.created_at,
      },
    });
  });

  // Officer only: upload preparation file (PDF, PNG, JPEG, DOCX, XLSX)
  router.post('/upload', requireRole('admin'), fileUpload.single('file'), async (req, res) => {
    const meta = createPrepFileMetaSchema.parse(req.body);
    const validated = validateUploadedFile({
      file: req.file,
      allowedTypes: ['pdf', 'png', 'jpeg', 'docx', 'xlsx'],
      maxBytes: deps.maxPrepFileBytes,
      label: 'preparation material',
    });

    await deps.storage.put(validated.storageKey, req.file!.buffer);

    try {
      const created = await deps.db.withTransaction(async (client) => {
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
          created_at: string;
        }>(
          `INSERT INTO prep_materials (title, category, content_url, file_id, uploaded_by)
           VALUES ($1, $2::prep_category, $3, $4, $5)
           RETURNING id::text AS id, title, category::text AS category, created_at::text AS created_at`,
          [meta.title, meta.category, `/api/files/${fileId}`, fileId, req.auth!.user.id],
        );
        const row = insertRes.rows[0]!;
        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'prep.created',
          details: { materialId: row.id, category: row.category, type: 'file', fileId },
        });
        return { ...row, fileId };
      });

      res.status(201).json({
        material: {
          id: created.id,
          title: created.title,
          category: created.category,
          contentUrl: `/api/files/${created.fileId}`,
          fileId: created.fileId,
          isFile: true,
          createdAt: created.created_at,
        },
      });
    } catch (err) {
      await deps.storage.delete(validated.storageKey);
      throw err;
    }
  });

  router.patch('/:id', requireRole('admin'), async (req, res) => {
    const id = parseBigIntIdString(req.params.id, 'material ID');
    const input = updatePrepSchema.parse(req.body);

    const updated = await deps.db.withTransaction(async (client) => {
      const existingRes = await client.query<{
        id: string;
        title: string;
        category: 'aptitude' | 'technical' | 'interview';
        content_url: string;
        file_id: string | null;
      }>(
        `SELECT id::text AS id, title, category::text AS category, content_url, file_id::text AS file_id
         FROM prep_materials WHERE id = $1`,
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

      await client.query(
        `UPDATE prep_materials
         SET title = $2, category = $3::prep_category, content_url = $4
         WHERE id = $1`,
        [id, nextTitle, nextCategory, nextUrl],
      );
      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: 'prep.updated',
        details: { materialId: id, category: nextCategory },
      });

      return {
        id,
        title: nextTitle,
        category: nextCategory,
        contentUrl: existing.file_id ? `/api/files/${existing.file_id}` : nextUrl,
        fileId: existing.file_id,
        isFile: existing.file_id !== null,
      };
    });

    res.status(200).json({ material: updated });
  });

  router.delete('/:id', requireRole('admin'), async (req, res) => {
    const id = parseBigIntIdString(req.params.id, 'material ID');

    const storageKey = await deps.db.withTransaction(async (client) => {
      const existingRes = await client.query<{
        file_id: string | null;
        storage_key: string | null;
      }>(
        `SELECT p.file_id::text AS file_id, sf.storage_key
         FROM prep_materials p
         LEFT JOIN stored_files sf ON sf.id = p.file_id
         WHERE p.id = $1`,
        [id],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'Preparation material not found.');
      }

      await client.query('DELETE FROM prep_materials WHERE id = $1', [id]);
      if (existing.file_id) {
        await client.query('DELETE FROM stored_files WHERE id = $1', [existing.file_id]);
      }

      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: 'prep.deleted',
        details: { materialId: id },
      });

      return existing.storage_key;
    });

    if (storageKey) {
      await deps.storage.delete(storageKey);
    }

    res.status(200).json({ message: 'Preparation material deleted.' });
  });

  return router;
}
