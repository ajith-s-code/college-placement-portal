import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { writeAuditLog } from '../auth/audit.js';
import { generateOpaqueToken, sha256Hex } from '../auth/crypto.js';
import { issueAuthToken } from '../auth/tokens.js';
import type { DbPool } from '../db/types.js';
import { validateStudentCsv } from '../imports/studentCsv.js';
import type { Mailer } from '../mail/mailer.js';
import { requirePasswordChanged, requireRole } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { enqueueDrivePublishedNotifications } from '../notifications/enqueue.js';
import { previewResultsCsv, recalculateApplicationsForDrive } from '../results/engine.js';
import type { FileStorage } from '../storage/types.js';
import { validateCsvFile, validateUploadedFile } from '../storage/validate.js';
import { buildPaginated, parsePagination } from '../utils/pagination.js';
import { getPgErrorCode, parseBigIntIdString, parsePositiveIntId } from '../utils/validation.js';

export interface OfficerRouterDeps {
  db: DbPool;
  storage: FileStorage;
  mailer: Mailer;
  appBaseUrl: string;
  authTokenExpiryHours: number;
  maxAttachmentBytes: number;
  maxCsvBytes: number;
  maxCsvRows: number;
}

const httpsUrlSchema = z
  .string()
  .trim()
  .url('Website must be a valid URL.')
  .refine((val) => val.toLowerCase().startsWith('https://'), {
    message: 'Website URL must use https://.',
  });

const createCompanySchema = z
  .object({
    name: z.string().trim().min(2).max(150),
    website: httpsUrlSchema.nullable().optional(),
  })
  .strict();

const updateCompanySchema = z
  .object({
    name: z.string().trim().min(2).max(150).optional(),
    website: httpsUrlSchema.nullable().optional(),
  })
  .strict()
  .refine((val) => val.name !== undefined || val.website !== undefined, {
    message: 'Provide at least one field to update.',
  });

const roundInputSchema = z
  .object({
    roundNo: z.number().int().positive().max(20),
    name: z.string().trim().min(2).max(120),
    isFinal: z.boolean().default(false),
  })
  .strict();

const createDriveSchema = z
  .object({
    companyId: z.string().regex(/^[1-9]\d*$/, 'Invalid company ID.'),
    title: z.string().trim().min(2).max(160),
    description: z.string().trim().max(5000).nullable().optional(),
    location: z.string().trim().max(200).nullable().optional(),
    packageDetails: z.string().trim().max(200).nullable().optional(),
    driveEmail: z.string().trim().email().max(254).nullable().optional(),
    driveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'driveDate must be YYYY-MM-DD.'),
    deadline: z.string().datetime({ offset: true }),
    minCgpa: z.number().min(0).max(10).default(0),
    maxArrears: z.number().int().min(0).max(100).nullable().optional(),
    departmentIds: z.array(z.number().int().positive()).max(100).default([]),
    batchYears: z.array(z.number().int().min(2000).max(2100)).max(20).default([]),
    rounds: z.array(roundInputSchema).max(20).default([]),
  })
  .strict();

const updateDriveSchema = z
  .object({
    title: z.string().trim().min(2).max(160).optional(),
    description: z.string().trim().max(5000).nullable().optional(),
    location: z.string().trim().max(200).nullable().optional(),
    packageDetails: z.string().trim().max(200).nullable().optional(),
    driveEmail: z.string().trim().email().max(254).nullable().optional(),
    driveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    deadline: z.string().datetime({ offset: true }).optional(),
    minCgpa: z.number().min(0).max(10).optional(),
    maxArrears: z.number().int().min(0).max(100).nullable().optional(),
    departmentIds: z.array(z.number().int().positive()).max(100).optional(),
    batchYears: z.array(z.number().int().min(2000).max(2100)).max(20).optional(),
  })
  .strict();

const changeDriveStatusSchema = z
  .object({
    status: z.enum(['published', 'closed', 'cancelled']),
  })
  .strict();

const replaceRoundsSchema = z
  .object({
    rounds: z.array(roundInputSchema).min(1).max(20),
  })
  .strict();

const upsertSingleResultSchema = z
  .object({
    outcome: z.enum(['cleared', 'not_cleared', 'absent']),
  })
  .strict();

const ALLOWED_STATUS_TRANSITIONS = new Map<string, Set<string>>([
  ['draft', new Set(['published', 'cancelled'])],
  ['published', new Set(['closed', 'cancelled'])],
  ['closed', new Set([])],
  ['cancelled', new Set([])],
]);

function validateRoundList(rounds: Array<{ roundNo: number; name: string; isFinal: boolean }>): void {
  const seenNos = new Set<number>();
  let finalRoundNo: number | null = null;
  let maxRoundNo = 0;

  for (const round of rounds) {
    if (seenNos.has(round.roundNo)) {
      throw new AppError(400, `Duplicate round number: ${round.roundNo}.`);
    }
    seenNos.add(round.roundNo);
    if (round.roundNo > maxRoundNo) {
      maxRoundNo = round.roundNo;
    }
    if (round.isFinal) {
      if (finalRoundNo !== null) {
        throw new AppError(400, 'At most one round can be marked as final.');
      }
      finalRoundNo = round.roundNo;
    }
  }

  if (finalRoundNo !== null && finalRoundNo !== maxRoundNo) {
    throw new AppError(400, 'The final round must be the highest-numbered round for the drive.');
  }
}

export function createOfficerRouter(deps: OfficerRouterDeps): Router {
  const router = Router();
  router.use(requirePasswordChanged, requireRole('admin', 'super_admin'));

  const attachmentUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: deps.maxAttachmentBytes, files: 1 },
  });

  const csvUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: deps.maxCsvBytes, files: 1 },
  });

  // --- Departments (read-only list for drive eligibility selection) ---
  router.get('/departments', async (_req, res) => {
    const rowsRes = await deps.db.query<{
      id: number;
      code: string;
      name: string;
      stream: 'aided' | 'unaided';
    }>(
      'SELECT id, name, stream::text AS stream FROM departments WHERE deleted_at IS NULL ORDER BY stream ASC, name ASC',
    );
    res.status(200).json({ items: rowsRes.rows });
  });

  // --- Companies ---
  router.get('/companies', async (req, res) => {
    const pagination = parsePagination(req.query);
    const search = typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim() : null;

    const conditions: string[] = ['c.deleted_at IS NULL'];
    const values: unknown[] = [];
    if (search) {
      values.push(`%${search}%`);
      conditions.push(`c.name ILIKE $${values.length}`);
    }
    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    const totalRes = await deps.db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM companies c ${whereClause}`,
      values,
    );

    values.push(pagination.limit, pagination.offset);
    const itemsRes = await deps.db.query<{
      id: string;
      name: string;
      website: string | null;
      drive_count: string;
    }>(
      `SELECT
         c.id::text AS id,
         c.name,
         c.website,
         (SELECT count(*)::text FROM drives d WHERE d.company_id = c.id AND d.deleted_at IS NULL) AS drive_count
       FROM companies c
       ${whereClause}
       ORDER BY c.name ASC
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );

    res.status(200).json(
      buildPaginated(
        itemsRes.rows.map((r) => ({
          id: r.id,
          name: r.name,
          website: r.website,
          driveCount: Number(r.drive_count),
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  router.post('/companies', async (req, res) => {
    const input = createCompanySchema.parse(req.body);
    try {
      const company = await deps.db.withTransaction(async (client) => {
        const result = await client.query<{ id: string; name: string; website: string | null }>(
          'INSERT INTO companies (name, website) VALUES ($1, $2) RETURNING id::text AS id, name, website',
          [input.name, input.website ?? null],
        );
        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'company.created',
          details: { companyId: result.rows[0]!.id, name: input.name },
        });
        return result.rows[0]!;
      });
      res.status(201).json({ company });
    } catch (err) {
      if (getPgErrorCode(err) === '23505') {
        throw new AppError(409, 'A company with that name already exists.');
      }
      throw err;
    }
  });

  router.patch('/companies/:id', async (req, res) => {
    const id = parseBigIntIdString(req.params.id, 'company ID');
    const input = updateCompanySchema.parse(req.body);

    try {
      const company = await deps.db.withTransaction(async (client) => {
        const existingRes = await client.query<{ id: string; name: string; website: string | null }>(
          'SELECT id::text AS id, name, website FROM companies WHERE id = $1 AND deleted_at IS NULL',
          [id],
        );
        if (!existingRes.rows[0]) {
          throw new AppError(404, 'Company not found.');
        }

        const nextName = input.name ?? existingRes.rows[0].name;
        const nextWebsite =
          input.website !== undefined ? input.website : existingRes.rows[0].website;

        const updated = await client.query<{ id: string; name: string; website: string | null }>(
          'UPDATE companies SET name = $2, website = $3 WHERE id = $1 RETURNING id::text AS id, name, website',
          [id, nextName, nextWebsite],
        );
        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'company.updated',
          details: { companyId: id, name: nextName },
        });
        return updated.rows[0]!;
      });
      res.status(200).json({ company });
    } catch (err) {
      if (getPgErrorCode(err) === '23505') {
        throw new AppError(409, 'A company with that name already exists.');
      }
      throw err;
    }
  });

  // --- Drives ---
  router.get('/drives', async (req, res) => {
    const pagination = parsePagination(req.query);
    const allowedStatuses = new Set(['draft', 'published', 'closed', 'cancelled']);
    const statusFilter =
      typeof req.query.status === 'string' && allowedStatuses.has(req.query.status)
        ? req.query.status
        : null;

    const conditions: string[] = ['d.deleted_at IS NULL', 'c.deleted_at IS NULL'];
    const values: unknown[] = [];
    if (statusFilter) {
      values.push(statusFilter);
      conditions.push(`d.status = $${values.length}::drive_status`);
    }
    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    const totalRes = await deps.db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM drives d JOIN companies c ON c.id = d.company_id ${whereClause}`,
      values,
    );

    values.push(pagination.limit, pagination.offset);
    const rowsRes = await deps.db.query<{
      id: string;
      company_id: string;
      company_name: string;
      title: string;
      location: string | null;
      package_details: string | null;
      drive_date: string;
      deadline: string;
      min_cgpa: string;
      max_arrears: number | null;
      status: string;
      application_count: string;
    }>(
      `SELECT
         d.id::text AS id,
         d.company_id::text AS company_id,
         c.name AS company_name,
         d.title,
         d.location,
         d.package_details,
         d.drive_date::text AS drive_date,
         d.deadline::text AS deadline,
         d.min_cgpa::text AS min_cgpa,
         d.max_arrears,
         d.status::text AS status,
         (SELECT count(*)::text FROM applications a WHERE a.drive_id = d.id AND a.status <> 'withdrawn') AS application_count
       FROM drives d
       JOIN companies c ON c.id = d.company_id
       ${whereClause}
       ORDER BY d.created_at DESC, d.id DESC
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );

    res.status(200).json(
      buildPaginated(
        rowsRes.rows.map((r) => ({
          id: r.id,
          companyId: r.company_id,
          companyName: r.company_name,
          title: r.title,
          location: r.location,
          packageDetails: r.package_details,
          driveDate: r.drive_date,
          deadline: r.deadline,
          minCgpa: Number(r.min_cgpa),
          maxArrears: r.max_arrears,
          status: r.status,
          applicationCount: Number(r.application_count),
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  router.get('/drives/:id', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.id, 'drive ID');

    const driveRes = await deps.db.query<{
      id: string;
      company_id: string;
      company_name: string;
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
    }>(
      `SELECT
         d.id::text AS id,
         d.company_id::text AS company_id,
         c.name AS company_name,
         d.title,
         d.description,
         d.location,
         d.package_details,
         d.drive_email,
         d.drive_date::text AS drive_date,
         d.deadline::text AS deadline,
         d.min_cgpa::text AS min_cgpa,
         d.max_arrears,
         d.status::text AS status
       FROM drives d
       JOIN companies c ON c.id = d.company_id
       WHERE d.id = $1 AND d.deleted_at IS NULL`,
      [driveId],
    );
    const d = driveRes.rows[0];
    if (!d) {
      throw new AppError(404, 'Drive not found.');
    }

    const [deptsRes, batchesRes, roundsRes, attachmentsRes, matchRes] = await Promise.all([
      deps.db.query<{ id: number; code: string; name: string; stream: 'aided' | 'unaided' }>(
        `SELECT dep.id, dep.code, dep.name, dep.stream::text AS stream
         FROM drive_departments dd
         JOIN departments dep ON dep.id = dd.department_id
         WHERE dd.drive_id = $1
         ORDER BY dep.stream ASC, dep.code ASC`,
        [driveId],
      ),
      deps.db.query<{ batch_year: number }>(
        'SELECT batch_year FROM drive_batches WHERE drive_id = $1 ORDER BY batch_year ASC',
        [driveId],
      ),
      deps.db.query<{ id: string; round_no: number; name: string; is_final: boolean }>(
        `SELECT id::text AS id, round_no, name, is_final
         FROM drive_rounds
         WHERE drive_id = $1 AND deleted_at IS NULL
         ORDER BY round_no ASC`,
        [driveId],
      ),
      deps.db.query<{ id: string; file_name: string; file_id: string | null; file_url: string }>(
        `SELECT id::text AS id, file_name, file_id::text AS file_id, file_url
         FROM drive_attachments
         WHERE drive_id = $1
         ORDER BY id ASC`,
        [driveId],
      ),
      deps.db.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM drives dr
         JOIN drive_departments dd ON dd.drive_id = dr.id
         JOIN users u ON u.department_id = dd.department_id AND u.role = 'student' AND u.is_active AND u.deleted_at IS NULL
         JOIN student_profiles s ON s.user_id = u.id
         JOIN drive_batches b ON b.drive_id = dr.id AND b.batch_year = s.batch_year
         WHERE dr.id = $1
           AND dr.deleted_at IS NULL
           AND s.cgpa >= dr.min_cgpa
           AND (dr.max_arrears IS NULL OR s.arrears <= dr.max_arrears)`,
        [driveId],
      ),
    ]);

    res.status(200).json({
      drive: {
        id: d.id,
        companyId: d.company_id,
        companyName: d.company_name,
        title: d.title,
        description: d.description,
        location: d.location,
        packageDetails: d.package_details,
        driveEmail: d.drive_email,
        driveDate: d.drive_date,
        deadline: d.deadline,
        minCgpa: Number(d.min_cgpa),
        maxArrears: d.max_arrears,
        status: d.status,
        matchingStudentCount: Number(matchRes.rows[0]!.count),
        departments: deptsRes.rows,
        batchYears: batchesRes.rows.map((b) => b.batch_year),
        rounds: roundsRes.rows.map((r) => ({
          id: r.id,
          roundNo: r.round_no,
          name: r.name,
          isFinal: r.is_final,
        })),
        attachments: attachmentsRes.rows.map((a) => ({
          id: a.id,
          fileName: a.file_name,
          fileId: a.file_id,
          downloadUrl: a.file_id ? `/api/files/${a.file_id}` : a.file_url,
        })),
      },
    });
  });

  router.post('/drives', async (req, res) => {
    const input = createDriveSchema.parse(req.body);
    if (input.rounds.length > 0) {
      validateRoundList(input.rounds);
    }

    const uniqueDeptIds = Array.from(new Set(input.departmentIds));
    const uniqueBatches = Array.from(new Set(input.batchYears));

    try {
      const created = await deps.db.withTransaction(async (client) => {
        const compCheck = await client.query(
          'SELECT 1 FROM companies WHERE id = $1 AND deleted_at IS NULL',
          [
          input.companyId,
        ]);
        if (!compCheck.rows[0]) {
          throw new AppError(404, 'Company not found.');
        }

        const driveRes = await client.query<{ id: string }>(
          `INSERT INTO drives (
             company_id, title, description, location, package_details, drive_email,
             drive_date, deadline, min_cgpa, max_arrears, status, created_by
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'draft', $11)
           RETURNING id::text AS id`,
          [
            input.companyId,
            input.title,
            input.description ?? null,
            input.location ?? null,
            input.packageDetails ?? null,
            input.driveEmail ?? null,
            input.driveDate,
            input.deadline,
            input.minCgpa,
            input.maxArrears ?? null,
            req.auth!.user.id,
          ],
        );
        const driveId = driveRes.rows[0]!.id;

        for (const deptId of uniqueDeptIds) {
          await client.query(
            'INSERT INTO drive_departments (drive_id, department_id) VALUES ($1, $2)',
            [driveId, deptId],
          );
        }
        for (const year of uniqueBatches) {
          await client.query(
            'INSERT INTO drive_batches (drive_id, batch_year) VALUES ($1, $2)',
            [driveId, year],
          );
        }
        for (const round of input.rounds) {
          await client.query(
            'INSERT INTO drive_rounds (drive_id, round_no, name, is_final) VALUES ($1, $2, $3, $4)',
            [driveId, round.roundNo, round.name, round.isFinal],
          );
        }

        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'drive.created',
          details: { driveId, companyId: input.companyId, title: input.title },
        });

        return { id: driveId, status: 'draft' as const };
      });

      res.status(201).json({ drive: created });
    } catch (err) {
      if (getPgErrorCode(err) === '23503') {
        throw new AppError(400, 'One or more referenced departments do not exist.');
      }
      if (getPgErrorCode(err) === 'P0001') {
        throw new AppError(400, err instanceof Error ? err.message : 'Invalid drive rounds.');
      }
      throw err;
    }
  });

  router.patch('/drives/:id', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.id, 'drive ID');
    const input = updateDriveSchema.parse(req.body);

    try {
      const updated = await deps.db.withTransaction(async (client) => {
        const existingRes = await client.query<{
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
        }>(
          `SELECT title, description, location, package_details, drive_email,
                  drive_date::text AS drive_date, deadline::text AS deadline,
                  min_cgpa::text AS min_cgpa, max_arrears, status::text AS status
           FROM drives
           WHERE id = $1`,
          [driveId],
        );
        const existing = existingRes.rows[0];
        if (!existing) {
          throw new AppError(404, 'Drive not found.');
        }

        await client.query(
          `UPDATE drives
           SET title = $2, description = $3, location = $4, package_details = $5,
               drive_email = $6, drive_date = $7, deadline = $8, min_cgpa = $9, max_arrears = $10
           WHERE id = $1`,
          [
            driveId,
            input.title ?? existing.title,
            input.description !== undefined ? input.description : existing.description,
            input.location !== undefined ? input.location : existing.location,
            input.packageDetails !== undefined ? input.packageDetails : existing.package_details,
            input.driveEmail !== undefined ? input.driveEmail : existing.drive_email,
            input.driveDate ?? existing.drive_date,
            input.deadline ?? existing.deadline,
            input.minCgpa ?? Number(existing.min_cgpa),
            input.maxArrears !== undefined ? input.maxArrears : existing.max_arrears,
          ],
        );

        if (input.departmentIds !== undefined) {
          await client.query('DELETE FROM drive_departments WHERE drive_id = $1', [driveId]);
          for (const deptId of new Set(input.departmentIds)) {
            await client.query(
              'INSERT INTO drive_departments (drive_id, department_id) VALUES ($1, $2)',
              [driveId, deptId],
            );
          }
        }
        if (input.batchYears !== undefined) {
          await client.query('DELETE FROM drive_batches WHERE drive_id = $1', [driveId]);
          for (const year of new Set(input.batchYears)) {
            await client.query(
              'INSERT INTO drive_batches (drive_id, batch_year) VALUES ($1, $2)',
              [driveId, year],
            );
          }
        }

        let notifiedStudents = 0;
        if (existing.status === 'published') {
          const openCheck = await client.query<{ is_open: boolean }>(
            'SELECT (deadline >= now()) AS is_open FROM drives WHERE id = $1 AND deleted_at IS NULL',
            [driveId],
          );
          if (openCheck.rows[0]?.is_open) {
            notifiedStudents = await enqueueDrivePublishedNotifications(client, driveId);
          }
        }

        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'drive.updated',
          details: { driveId, notifiedStudents },
        });
        return { id: driveId, notifiedStudents };
      });

      res.status(200).json({ drive: updated });
    } catch (err) {
      if (getPgErrorCode(err) === '23503') {
        throw new AppError(400, 'One or more referenced departments do not exist.');
      }
      throw err;
    }
  });

  router.post('/drives/:id/status', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.id, 'drive ID');
    const input = changeDriveStatusSchema.parse(req.body);

    const updated = await deps.db.withTransaction(async (client) => {
      const existingRes = await client.query<{ status: string }>(
        'SELECT status::text AS status FROM drives WHERE id = $1 AND deleted_at IS NULL',
        [driveId],
      );
      const current = existingRes.rows[0]?.status;
      if (!current) {
        throw new AppError(404, 'Drive not found.');
      }

      const allowedNext = ALLOWED_STATUS_TRANSITIONS.get(current);
      if (!allowedNext || !allowedNext.has(input.status)) {
        throw new AppError(400, `Cannot change drive status from ${current} to ${input.status}.`);
      }

      if (input.status === 'published') {
        const metaRes = await client.query<{ depts: string; batches: string }>(
          `SELECT
             (SELECT count(*)::text FROM drive_departments WHERE drive_id = $1) AS depts,
             (SELECT count(*)::text FROM drive_batches WHERE drive_id = $1) AS batches`,
          [driveId],
        );
        if (Number(metaRes.rows[0]!.depts) === 0 || Number(metaRes.rows[0]!.batches) === 0) {
          throw new AppError(
            400,
            'Assign at least one department and one batch year before publishing a drive.',
          );
        }
      }

      await client.query('UPDATE drives SET status = $2::drive_status WHERE id = $1', [
        driveId,
        input.status,
      ]);

      let notifiedStudents = 0;
      if (input.status === 'published') {
        notifiedStudents = await enqueueDrivePublishedNotifications(client, driveId);
      }

      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: 'drive.status_changed',
        details: { driveId, from: current, to: input.status, notifiedStudents },
      });

      return { id: driveId, status: input.status, notifiedStudents };
    });

    res.status(200).json({ drive: updated });
  });

  router.put('/drives/:id/rounds', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.id, 'drive ID');
    const input = replaceRoundsSchema.parse(req.body);
    validateRoundList(input.rounds);

    try {
      const rounds = await deps.db.withTransaction(async (client) => {
        const driveCheck = await client.query(
          'SELECT 1 FROM drives WHERE id = $1 AND deleted_at IS NULL',
          [driveId],
        );
        if (!driveCheck.rows[0]) {
          throw new AppError(404, 'Drive not found.');
        }

        const prevFinalRes = await client.query<{ round_no: number }>(
          'SELECT round_no FROM drive_rounds WHERE drive_id = $1 AND is_final = TRUE AND deleted_at IS NULL',
          [driveId],
        );
        const prevFinalRoundNo = prevFinalRes.rows[0]?.round_no ?? null;

        // Clear is_final first so moving the final flag inside one transaction never collides.
        await client.query(
          'UPDATE drive_rounds SET is_final = FALSE WHERE drive_id = $1 AND deleted_at IS NULL',
          [driveId],
        );

        const desiredRoundNos = new Set(input.rounds.map((r) => r.roundNo));
        const existingRes = await client.query<{
          id: string;
          round_no: number;
          has_results: boolean;
        }>(
          `SELECT
             dr.id::text AS id,
             dr.round_no,
             EXISTS (
               SELECT 1 FROM round_results rr
               WHERE rr.round_id = dr.id AND rr.deleted_at IS NULL
             ) AS has_results
           FROM drive_rounds dr
           WHERE dr.drive_id = $1 AND dr.deleted_at IS NULL`,
          [driveId],
        );

        for (const existing of existingRes.rows) {
          if (!desiredRoundNos.has(existing.round_no)) {
            if (existing.has_results) {
              throw new AppError(
                409,
                `Round ${existing.round_no} already has uploaded results and cannot be removed.`,
              );
            }
            await client.query('UPDATE drive_rounds SET deleted_at = now() WHERE id = $1', [
              existing.id,
            ]);
          }
        }

        for (const round of input.rounds) {
          await client.query(
            `INSERT INTO drive_rounds (drive_id, round_no, name, is_final)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (drive_id, round_no) WHERE deleted_at IS NULL
             DO UPDATE SET name = EXCLUDED.name, is_final = EXCLUDED.is_final`,
            [driveId, round.roundNo, round.name, round.isFinal],
          );
        }

        const newFinalRoundNo = input.rounds.find((r) => r.isFinal)?.roundNo ?? null;
        let statusChanges: unknown[] = [];
        if (prevFinalRoundNo !== newFinalRoundNo) {
          statusChanges = await recalculateApplicationsForDrive(client, {
            driveId,
            reason: 'The final round designation for this drive was updated.',
          });
        }

        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'drive.rounds_updated',
          details: {
            driveId,
            roundCount: input.rounds.length,
            finalRoundChanged: prevFinalRoundNo !== newFinalRoundNo,
            recalculatedCount: statusChanges.length,
          },
        });

        const updatedRes = await client.query<{
          id: string;
          round_no: number;
          name: string;
          is_final: boolean;
        }>(
          `SELECT id::text AS id, round_no, name, is_final
           FROM drive_rounds
           WHERE drive_id = $1
           ORDER BY round_no ASC`,
          [driveId],
        );
        return updatedRes.rows.map((r) => ({
          id: r.id,
          roundNo: r.round_no,
          name: r.name,
          isFinal: r.is_final,
        }));
      });

      res.status(200).json({ rounds });
    } catch (err) {
      if (getPgErrorCode(err) === 'P0001') {
        throw new AppError(400, 'The final round must be the highest-numbered round for the drive.');
      }
      throw err;
    }
  });

  // --- Drive Attachments ---
  router.post(
    '/drives/:id/attachments',
    attachmentUpload.single('file'),
    async (req, res) => {
      const driveId = parseBigIntIdString(req.params.id, 'drive ID');

      const driveCheck = await deps.db.query(
        'SELECT 1 FROM drives WHERE id = $1 AND deleted_at IS NULL',
        [driveId],
      );
      if (!driveCheck.rows[0]) {
        throw new AppError(404, 'Drive not found.');
      }

      const validated = validateUploadedFile({
        file: req.file,
        allowedTypes: ['pdf', 'png', 'jpeg', 'docx', 'xlsx'],
        maxBytes: deps.maxAttachmentBytes,
        label: 'attachment',
      });

      await deps.storage.put(validated.storageKey, req.file!.buffer);

      try {
        const attachment = await deps.db.withTransaction(async (client) => {
          const fileRes = await client.query<{ id: string }>(
            `INSERT INTO stored_files (
               storage_key, original_name, mime_type, size_bytes, sha256,
               purpose, owner_id, drive_id
             )
             VALUES ($1, $2, $3, $4, $5, 'drive_attachment', $6, $7)
             RETURNING id::text AS id`,
            [
              validated.storageKey,
              validated.originalName,
              validated.mimeType,
              validated.sizeBytes,
              validated.sha256,
              req.auth!.user.id,
              driveId,
            ],
          );
          const fileId = fileRes.rows[0]!.id;

          const attRes = await client.query<{ id: string }>(
            `INSERT INTO drive_attachments (drive_id, file_name, file_url, file_id)
             VALUES ($1, $2, $3, $4)
             RETURNING id::text AS id`,
            [driveId, validated.originalName, `/api/files/${fileId}`, fileId],
          );

          await writeAuditLog(client, {
            actorId: req.auth!.user.id,
            action: 'drive.attachment_uploaded',
            details: { driveId, fileId, sizeBytes: validated.sizeBytes },
          });

          return {
            id: attRes.rows[0]!.id,
            fileId,
            fileName: validated.originalName,
            sizeBytes: validated.sizeBytes,
            downloadUrl: `/api/files/${fileId}`,
          };
        });

        res.status(201).json({ attachment });
      } catch (err) {
        await deps.storage.delete(validated.storageKey);
        throw err;
      }
    },
  );

  router.delete('/drives/:id/attachments/:attachmentId', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.id, 'drive ID');
    const attachmentId = parseBigIntIdString(req.params.attachmentId, 'attachment ID');

    const storageKey = await deps.db.withTransaction(async (client) => {
      const existingRes = await client.query<{
        file_id: string | null;
        storage_key: string | null;
      }>(
        `SELECT da.file_id::text AS file_id, sf.storage_key
         FROM drive_attachments da
         LEFT JOIN stored_files sf ON sf.id = da.file_id
         WHERE da.id = $1 AND da.drive_id = $2`,
        [attachmentId, driveId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'Attachment not found.');
      }

      await client.query('DELETE FROM drive_attachments WHERE id = $1 AND drive_id = $2', [
        attachmentId,
        driveId,
      ]);
      if (existing.file_id) {
        await client.query('DELETE FROM stored_files WHERE id = $1', [existing.file_id]);
      }

      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: 'drive.attachment_deleted',
        details: { driveId, attachmentId },
      });

      return existing.storage_key;
    });

    if (storageKey) {
      await deps.storage.delete(storageKey);
    }

    res.status(200).json({ message: 'Attachment deleted.' });
  });

  // --- Round Results: CSV preview/confirm, single correction, and deletion ---
  router.post(
    '/drives/:driveId/rounds/:roundId/results/preview',
    csvUpload.single('file'),
    async (req, res) => {
      const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
      const roundId = parseBigIntIdString(req.params.roundId, 'round ID');
      const csvBuffer = validateCsvFile({ file: req.file, maxBytes: deps.maxCsvBytes });

      const preview = await previewResultsCsv(deps.db, {
        driveId,
        roundId,
        csvBuffer,
        maxRows: deps.maxCsvRows,
      });
      res.status(200).json(preview);
    },
  );

  router.post(
    '/drives/:driveId/rounds/:roundId/results/confirm',
    csvUpload.single('file'),
    async (req, res) => {
      const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
      const roundId = parseBigIntIdString(req.params.roundId, 'round ID');
      const csvBuffer = validateCsvFile({ file: req.file, maxBytes: deps.maxCsvBytes });

      try {
        const outcomeSummary = await deps.db.withTransaction(async (client) => {
          const preview = await previewResultsCsv(client, {
            driveId,
            roundId,
            csvBuffer,
            maxRows: deps.maxCsvRows,
          });
          if (!preview.canConfirm) {
            throw new AppError(
              400,
              'Result upload aborted because mismatches were found. No results were saved.',
              {
                code: 'results_validation_failed',
                details: {
                  mismatchCount: preview.mismatchCount,
                  mismatches: preview.mismatches,
                  missingActiveApplicants: preview.missingActiveApplicants,
                },
              },
            );
          }

          const affectedAppIds: string[] = [];
          for (const match of preview.matches) {
          await client.query(
            `INSERT INTO round_results (round_id, application_id, drive_id, outcome, uploaded_by, uploaded_at, deleted_at)
             VALUES ($1, $2, $3, $4::round_outcome, $5, now(), NULL)
             ON CONFLICT (round_id, application_id)
             DO UPDATE SET outcome = EXCLUDED.outcome, uploaded_by = EXCLUDED.uploaded_by, uploaded_at = now(), deleted_at = NULL`,
            [roundId, match.applicationId, driveId, match.outcome, req.auth!.user.id],
          );
            affectedAppIds.push(match.applicationId);
          }

          const changes = await recalculateApplicationsForDrive(client, {
            driveId,
            applicationIds: affectedAppIds,
            reason: 'Round results were published.',
          });

          await writeAuditLog(client, {
            actorId: req.auth!.user.id,
            action: 'results.csv_uploaded',
            details: {
              driveId,
              roundId,
              savedCount: preview.matches.length,
              statusChanges: changes.length,
            },
          });

          return {
            savedCount: preview.matches.length,
            statusChanges: changes,
            missingActiveApplicants: preview.missingActiveApplicants,
          };
        });

        res.status(200).json(outcomeSummary);
      } catch (err) {
        if (getPgErrorCode(err) === 'P0001') {
          throw new AppError(400, 'Cannot record results for a withdrawn application.');
        }
        throw err;
      }
    },
  );

  router.put(
    '/drives/:driveId/rounds/:roundId/results/:applicationId',
    async (req, res) => {
      const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
      const roundId = parseBigIntIdString(req.params.roundId, 'round ID');
      const applicationId = parseBigIntIdString(req.params.applicationId, 'application ID');
      const input = upsertSingleResultSchema.parse(req.body);

      try {
        const result = await deps.db.withTransaction(async (client) => {
          const roundCheck = await client.query(
            'SELECT 1 FROM drive_rounds WHERE id = $1 AND drive_id = $2 AND deleted_at IS NULL',
            [roundId, driveId],
          );
          if (!roundCheck.rows[0]) {
            throw new AppError(404, 'Round not found for this drive.');
          }

          const appRes = await client.query<{ status: string }>(
            'SELECT status::text AS status FROM applications WHERE id = $1 AND drive_id = $2',
            [applicationId, driveId],
          );
          const appRow = appRes.rows[0];
          if (!appRow) {
            throw new AppError(404, 'Application not found for this drive.');
          }
          if (appRow.status === 'withdrawn') {
            throw new AppError(400, 'Cannot record results for a withdrawn application.');
          }

          await client.query(
            `INSERT INTO round_results (round_id, application_id, drive_id, outcome, uploaded_by, uploaded_at, deleted_at)
             VALUES ($1, $2, $3, $4::round_outcome, $5, now(), NULL)
             ON CONFLICT (round_id, application_id)
             DO UPDATE SET outcome = EXCLUDED.outcome, uploaded_by = EXCLUDED.uploaded_by, uploaded_at = now(), deleted_at = NULL`,
            [roundId, applicationId, driveId, input.outcome, req.auth!.user.id],
          );

          const changes = await recalculateApplicationsForDrive(client, {
            driveId,
            applicationIds: [applicationId],
            reason: 'A round result was corrected.',
            notifyAllChanged: true,
          });

          await writeAuditLog(client, {
            actorId: req.auth!.user.id,
            action: 'results.updated',
            details: { driveId, roundId, applicationId, outcome: input.outcome },
          });

          const latestStatus = await client.query<{ status: string }>(
            'SELECT status::text AS status FROM applications WHERE id = $1',
            [applicationId],
          );
          return {
            applicationId,
            roundId,
            outcome: input.outcome,
            status: latestStatus.rows[0]!.status,
            statusChanged: changes.length > 0,
          };
        });

        res.status(200).json({ result });
      } catch (err) {
        if (getPgErrorCode(err) === 'P0001') {
          throw new AppError(400, 'Cannot record results for a withdrawn application.');
        }
        throw err;
      }
    },
  );

  router.delete(
    '/drives/:driveId/rounds/:roundId/results/:applicationId',
    async (req, res) => {
      const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
      const roundId = parseBigIntIdString(req.params.roundId, 'round ID');
      const applicationId = parseBigIntIdString(req.params.applicationId, 'application ID');

      const result = await deps.db.withTransaction(async (client) => {
        const deleted = await client.query(
          `UPDATE round_results
           SET deleted_at = now()
           WHERE round_id = $1 AND application_id = $2 AND drive_id = $3 AND deleted_at IS NULL
           RETURNING round_id`,
          [roundId, applicationId, driveId],
        );
        if (!deleted.rows[0]) {
          throw new AppError(404, 'Round result not found.');
        }

        const changes = await recalculateApplicationsForDrive(client, {
          driveId,
          applicationIds: [applicationId],
          reason: 'A round result was removed.',
          notifyAllChanged: true,
        });

        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'results.deleted',
          details: { driveId, roundId, applicationId },
        });

        const latestStatus = await client.query<{ status: string }>(
          'SELECT status::text AS status FROM applications WHERE id = $1',
          [applicationId],
        );
        return {
          applicationId,
          roundId,
          status: latestStatus.rows[0]!.status,
          statusChanged: changes.length > 0,
        };
      });

      res.status(200).json({ result });
    },
  );

  // --- Drive Applications ---
  router.get('/drives/:id/applications', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.id, 'drive ID');
    const pagination = parsePagination(req.query);

    const driveCheck = await deps.db.query('SELECT 1 FROM drives WHERE id = $1', [driveId]);
    if (!driveCheck.rows[0]) {
      throw new AppError(404, 'Drive not found.');
    }

    const totalRes = await deps.db.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM applications WHERE drive_id = $1',
      [driveId],
    );

    const rowsRes = await deps.db.query<{
      application_id: string;
      student_id: string;
      name: string;
      email: string;
      register_no: string;
      department_name: string;
      department_stream: 'aided' | 'unaided';
      batch_year: number;
      cgpa: string;
      arrears: number;
      status: string;
      resume_file_id: string | null;
      applied_at: string;
    }>(
      `SELECT
         a.id::text AS application_id,
         u.id::text AS student_id,
         u.name,
         u.email,
         sp.register_no,
         dep.name AS department_name,
         dep.stream::text AS department_stream,
         sp.batch_year,
         sp.cgpa::text AS cgpa,
         sp.arrears,
         a.status::text AS status,
         sp.resume_file_id::text AS resume_file_id,
         a.applied_at::text AS applied_at
       FROM applications a
       JOIN users u ON u.id = a.student_id
       JOIN student_profiles sp ON sp.user_id = u.id
       JOIN departments dep ON dep.id = u.department_id
       WHERE a.drive_id = $1
       ORDER BY sp.register_no ASC
       LIMIT $2 OFFSET $3`,
      [driveId, pagination.limit, pagination.offset],
    );

    res.status(200).json(
      buildPaginated(
        rowsRes.rows.map((r) => ({
          applicationId: r.application_id,
          studentId: r.student_id,
          name: r.name,
          email: r.email,
          registerNo: r.register_no,
          departmentName: r.department_name,
          departmentStream: r.department_stream,
          batchYear: r.batch_year,
          cgpa: Number(r.cgpa),
          arrears: r.arrears,
          status: r.status,
          resumeFileId: r.resume_file_id,
          appliedAt: r.applied_at,
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  // --- Students directory ---
  router.get('/students', async (req, res) => {
    const pagination = parsePagination(req.query);
    const deptFilter = req.query.departmentId
      ? parsePositiveIntId(req.query.departmentId, 'department ID')
      : null;
    const batchFilter = req.query.batchYear
      ? parsePositiveIntId(req.query.batchYear, 'batch year')
      : null;
    const search =
      typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim() : null;

    const conditions = ["u.role = 'student'", 'u.deleted_at IS NULL'];
    const values: unknown[] = [];

    if (deptFilter !== null) {
      values.push(deptFilter);
      conditions.push(`u.department_id = $${values.length}`);
    }
    if (batchFilter !== null) {
      values.push(batchFilter);
      conditions.push(`sp.batch_year = $${values.length}`);
    }
    if (search) {
      values.push(`%${search}%`);
      conditions.push(
        `(u.name ILIKE $${values.length} OR u.email ILIKE $${values.length} OR sp.register_no ILIKE $${values.length})`,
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
      email: string;
      register_no: string;
      department_id: number;
      department_name: string;
      department_stream: 'aided' | 'unaided';
      batch_year: number;
      cgpa: string;
      arrears: number;
      is_active: boolean;
      activated_at: string | null;
      resume_file_id: string | null;
    }>(
      `SELECT
         u.id::text AS id,
         u.name,
         u.email,
         sp.register_no,
         u.department_id,
         dep.name AS department_name,
         dep.stream::text AS department_stream,
         sp.batch_year,
         sp.cgpa::text AS cgpa,
         sp.arrears,
         u.is_active,
         u.activated_at::text AS activated_at,
         sp.resume_file_id::text AS resume_file_id
       FROM users u
       JOIN student_profiles sp ON sp.user_id = u.id
       JOIN departments dep ON dep.id = u.department_id
       ${whereClause}
       ORDER BY sp.register_no ASC
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );

    res.status(200).json(
      buildPaginated(
        rowsRes.rows.map((r) => ({
          id: r.id,
          name: r.name,
          email: r.email,
          registerNo: r.register_no,
          departmentId: r.department_id,
          departmentName: r.department_name,
          departmentStream: r.department_stream,
          batchYear: r.batch_year,
          cgpa: Number(r.cgpa),
          arrears: r.arrears,
          isActive: r.is_active,
          activatedAt: r.activated_at,
          resumeFileId: r.resume_file_id,
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  // --- Student CSV Import (preview & confirm, all-or-nothing) ---
  router.post(
    '/students/import/preview',
    csvUpload.single('file'),
    async (req, res) => {
      const csvBuffer = validateCsvFile({
        file: req.file,
        maxBytes: deps.maxCsvBytes,
      });

      const preview = await validateStudentCsv(deps.db, csvBuffer, deps.maxCsvRows);
      res.status(200).json({
        totalRows: preview.totalRows,
        validCount: preview.validCount,
        errorCount: preview.errorCount,
        canConfirm: preview.canConfirm,
        validRows: preview.validRows,
        errors: preview.errors,
      });
    },
  );

  router.post(
    '/students/import/confirm',
    csvUpload.single('file'),
    async (req, res) => {
      const csvBuffer = validateCsvFile({
        file: req.file,
        maxBytes: deps.maxCsvBytes,
      });

      const emailsToSend: Array<{ email: string; name: string; rawToken: string }> = [];

      const importedCount = await deps.db.withTransaction(async (client) => {
        const validation = await validateStudentCsv(client, csvBuffer, deps.maxCsvRows);
        if (!validation.canConfirm) {
          throw new AppError(
            400,
            'CSV import aborted because validation errors were found. No accounts were saved.',
            {
              code: 'csv_validation_failed',
              details: {
                totalRows: validation.totalRows,
                validCount: validation.validCount,
                errorCount: validation.errorCount,
                errors: validation.errors,
              },
            },
          );
        }

        for (const row of validation.rowsToInsert) {
          // Non-loginable placeholder until the user completes the activation link flow
          // (where their chosen password is hashed with Argon2id). activated_at stays NULL.
          const pendingPlaceholder = `!pending_activation!${sha256Hex(generateOpaqueToken(32))}`;

          const userRes = await client.query<{ id: string }>(
            `INSERT INTO users (
               name, email, password_hash, role, department_id,
               must_change_password, is_active, activated_at
             )
             VALUES ($1, $2, $3, 'student', $4, TRUE, TRUE, NULL)
             RETURNING id::text AS id`,
            [row.name, row.email, pendingPlaceholder, row.departmentId],
          );
          const userId = userRes.rows[0]!.id;

          await client.query(
            `INSERT INTO student_profiles (user_id, register_no, batch_year, cgpa, arrears)
             VALUES ($1, $2, $3, $4, $5)`,
            [userId, row.registerNo, row.batchYear, row.cgpa, row.arrears],
          );

          const token = await issueAuthToken(client, {
            userId,
            purpose: 'account_activation',
            ttlMinutes: deps.authTokenExpiryHours * 60,
          });
          emailsToSend.push({
            email: row.email,
            name: row.name,
            rawToken: token.rawToken,
          });
        }

        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'students.csv_imported',
          details: { importedCount: validation.rowsToInsert.length },
        });

        return validation.rowsToInsert.length;
      });

      // Deliver activation links after the transaction commits cleanly.
      const base = deps.appBaseUrl.replace(/\/$/, '');
      for (const item of emailsToSend) {
        const activateUrl = `${base}/activate?token=${encodeURIComponent(item.rawToken)}`;
        await deps.mailer.sendMail({
          to: item.email,
          subject: 'Activate your Placement Portal student account',
          text: [
            `Hello ${item.name},`,
            '',
            'Your student account has been created on the College Placement Portal.',
            'Use the single-use link below to set your password and activate your account:',
            activateUrl,
            '',
            `This link expires in ${deps.authTokenExpiryHours} hours.`,
          ].join('\n'),
        });
      }

      res.status(201).json({
        importedCount,
        message: `Imported ${importedCount} student account(s) and queued activation links.`,
      });
    },
  );

  return router;
}
