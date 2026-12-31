import { Router } from 'express';
import JSZip from 'jszip';
import multer from 'multer';
import { z } from 'zod';
import { writeAuditLog } from '../auth/audit.js';
import { generateOpaqueToken, sha256Hex } from '../auth/crypto.js';
import { issueAuthToken } from '../auth/tokens.js';
import type { DbPool } from '../db/types.js';
import { softDeleteCompany, softDeleteDrive, softDeleteRound } from '../drives/deletes.js';
import {
  restoreCompany,
  restoreDrive,
  restorePrepMaterial,
  restoreRound,
  restoreRoundResult,
} from '../drives/restores.js';
import {
  MAX_DRIVE_IMAGES,
  MAX_NEXT_STEP_IMAGES,
  enqueueNextStepsNotifications,
  getDrivePublishWarnings,
  loadDriveImages,
  loadDriveNextSteps,
} from '../drives/nextSteps.js';
import { previewCompanyFormCsv } from '../forms/companyFormCsv.js';
import { validateStudentCsv } from '../imports/studentCsv.js';
import type { Mailer } from '../mail/mailer.js';
import { requirePasswordChanged, requireRole } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  enqueueDrivePublishedNotifications,
  enqueueNotification,
  enqueueRegisteredStudentsNotification,
} from '../notifications/enqueue.js';
import { previewResultsCsv, recalculateApplicationsForDrive } from '../results/engine.js';
import type { FileStorage } from '../storage/types.js';
import { sanitizeOriginalFilename, validateCsvFile, validateUploadedFile } from '../storage/validate.js';
import {
  assertFileIsClean,
  createNoopVirusScanner,
  type VirusScanner,
} from '../storage/virusScan.js';
import { buildCsv } from '../utils/csv.js';
import { buildPaginated, parsePagination } from '../utils/pagination.js';
import {
  formatIndiaDate,
  formatIndiaDateTime,
  isDeadlineBeforeDriveDateEndIst,
} from '../utils/time.js';
import { getPgErrorCode, parseBigIntIdString, parsePositiveIntId } from '../utils/validation.js';

export interface OfficerRouterDeps {
  db: DbPool;
  storage: FileStorage;
  virusScanner?: VirusScanner;
  mailer: Mailer;
  appBaseUrl: string;
  authTokenExpiryHours: number;
  maxAttachmentBytes: number;
  maxDriveImageBytes: number;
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

const httpsFormUrlSchema = z
  .string()
  .trim()
  .url('Company form link must be a valid URL.')
  .refine((val) => val.toLowerCase().startsWith('https://'), {
    message: 'Company form link must use https://.',
  });

const httpsCompanyLinkSchema = z
  .string()
  .trim()
  .url('Company link must be a valid URL.')
  .refine((val) => val.toLowerCase().startsWith('https://'), {
    message: 'Company link must use https://.',
  });

const upsertNextStepsSchema = z
  .object({
    instructions: z.string().trim().min(2, 'Enter Next steps instructions.').max(5000),
    linkUrl: z
      .string()
      .trim()
      .url('Next steps link must be a valid URL.')
      .refine((val) => val.toLowerCase().startsWith('https://'), {
        message: 'Next steps link must use https://.',
      })
      .nullable()
      .optional(),
    notifyStudents: z.boolean().default(true),
  })
  .strict();

const createDriveSchema = z
  .object({
    companyId: z.string().regex(/^[1-9]\d*$/, 'Invalid company ID.'),
    title: z.string().trim().min(2).max(160),
    description: z.string().trim().max(5000).nullable().optional(),
    location: z.string().trim().max(200).nullable().optional(),
    packageDetails: z.string().trim().max(200).nullable().optional(),
    cgpaNote: z.string().trim().max(300).nullable().optional(),
    driveEmail: z.string().trim().email().max(254).nullable().optional(),
    driveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'driveDate must be YYYY-MM-DD.'),
    deadline: z.string().datetime({ offset: true }),
    maxArrears: z.number().int().min(0).max(100).nullable().optional(),
    registrationType: z.enum(['in_portal', 'company_form']).default('in_portal'),
    registrationUrl: httpsFormUrlSchema.nullable().optional(),
    companyLink: httpsCompanyLinkSchema.nullable().optional(),
    noLinkProvided: z.boolean().default(false),
    departmentIds: z.array(z.number().int().positive()).max(100).default([]),
    batchYears: z.array(z.number().int().min(2000).max(2100)).max(20).default([]),
    rounds: z.array(roundInputSchema).max(20).default([]),
  })
  .strict()
  .refine(
    (v) => v.registrationType === 'in_portal' || Boolean(v.registrationUrl),
    { message: 'Company form drives require an https:// registration link.', path: ['registrationUrl'] },
  );

const updateDriveSchema = z
  .object({
    title: z.string().trim().min(2).max(160).optional(),
    description: z.string().trim().max(5000).nullable().optional(),
    location: z.string().trim().max(200).nullable().optional(),
    packageDetails: z.string().trim().max(200).nullable().optional(),
    cgpaNote: z.string().trim().max(300).nullable().optional(),
    driveEmail: z.string().trim().email().max(254).nullable().optional(),
    driveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    deadline: z.string().datetime({ offset: true }).optional(),
    maxArrears: z.number().int().min(0).max(100).nullable().optional(),
    registrationType: z.enum(['in_portal', 'company_form']).optional(),
    registrationUrl: httpsFormUrlSchema.nullable().optional(),
    companyLink: httpsCompanyLinkSchema.nullable().optional(),
    noLinkProvided: z.boolean().optional(),
    departmentIds: z.array(z.number().int().positive()).max(100).optional(),
    batchYears: z.array(z.number().int().min(2000).max(2100)).max(20).optional(),
  })
  .strict();

const rejectFormSchema = z
  .object({
    reason: z.string().trim().min(2, 'Enter a reason for rejecting this submission.').max(500),
  })
  .strict();

const changeDriveStatusSchema = z
  .object({
    status: z.enum(['published', 'closed', 'cancelled']),
  })
  .strict();

const eligibilityCheckSchema = z
  .object({
    departmentIds: z.array(z.number().int().positive()).max(100).optional(),
    batchYears: z.array(z.number().int().min(2000).max(2100)).max(20).optional(),
    maxArrears: z.number().int().min(0).max(100).nullable().optional(),
  })
  .strict();

interface AffectedStudent {
  applicationId: string;
  studentId: string;
  registerNo: string;
  name: string;
  departmentName: string;
  departmentStream: 'aided' | 'unaided';
  batchYear: number;
  arrears: number;
  status: string;
  reasons: string[];
}

async function findIneligibleRegisteredStudents(
  client: Pick<DbPool, 'query'>,
  driveId: string,
  proposed: {
    departmentIds: number[];
    batchYears: number[];
    maxArrears: number | null;
  },
): Promise<AffectedStudent[]> {
  const deptSet = new Set(proposed.departmentIds);
  const batchSet = new Set(proposed.batchYears);

  const appsRes = await client.query<{
    application_id: string;
    student_id: string;
    register_no: string;
    name: string;
    department_id: number;
    department_name: string;
    department_stream: 'aided' | 'unaided';
    batch_year: number;
    arrears: number;
    status: string;
  }>(
    `SELECT
       a.id::text AS application_id,
       a.student_id::text AS student_id,
       sp.register_no,
       u.name,
       u.department_id,
       dep.name AS department_name,
       dep.stream::text AS department_stream,
       sp.batch_year,
       sp.arrears,
       a.status::text AS status
     FROM applications a
     JOIN drives d ON d.id = a.drive_id
     JOIN users u ON u.id = a.student_id
     JOIN student_profiles sp ON sp.user_id = u.id
     JOIN departments dep ON dep.id = u.department_id
     LEFT JOIN drive_form_tracking ft
       ON ft.drive_id = a.drive_id AND ft.student_id = a.student_id
     WHERE a.drive_id = $1
       AND a.status <> 'withdrawn'
       AND (d.registration_type = 'in_portal' OR ft.form_status IN ('submitted', 'confirmed'))
     ORDER BY sp.register_no ASC`,
    [driveId],
  );

  const affected: AffectedStudent[] = [];
  for (const row of appsRes.rows) {
    const reasons: string[] = [];
    if (!deptSet.has(row.department_id)) {
      reasons.push('Course is no longer eligible');
    }
    if (!batchSet.has(row.batch_year)) {
      reasons.push(`Batch ${row.batch_year} is no longer eligible`);
    }
    if (proposed.maxArrears !== null && row.arrears > proposed.maxArrears) {
      reasons.push(`Arrears (${row.arrears}) exceed maximum (${proposed.maxArrears})`);
    }
    if (reasons.length > 0) {
      affected.push({
        applicationId: row.application_id,
        studentId: row.student_id,
        registerNo: row.register_no,
        name: row.name,
        departmentName: row.department_name,
        departmentStream: row.department_stream,
        batchYear: row.batch_year,
        arrears: row.arrears,
        status: row.status,
        reasons,
      });
    }
  }
  return affected;
}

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
  const scanner = deps.virusScanner ?? createNoopVirusScanner();
  router.use(requirePasswordChanged, requireRole('admin', 'super_admin'));

  const attachmentUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: deps.maxAttachmentBytes, files: 1 },
  });

  const driveImageUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: deps.maxDriveImageBytes, files: 1 },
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

  router.delete('/companies/:id', async (req, res) => {
    const companyId = parseBigIntIdString(req.params.id, 'company ID');
    await softDeleteCompany(deps.db, { companyId, actorId: req.auth!.user.id });
    res.status(200).json({ message: 'Company deleted.' });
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
      max_arrears: number | null;
      status: string;
      registration_type: 'in_portal' | 'company_form';
      registration_url: string | null;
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
         d.max_arrears,
         d.status::text AS status,
         d.registration_type::text AS registration_type,
         d.registration_url,
         (
           SELECT count(*)::text
           FROM applications a
           LEFT JOIN drive_form_tracking ft ON ft.drive_id = d.id AND ft.student_id = a.student_id
           WHERE a.drive_id = d.id
             AND a.status <> 'withdrawn'
             AND (d.registration_type = 'in_portal' OR ft.form_status IN ('submitted', 'confirmed'))
         ) AS application_count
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
          maxArrears: r.max_arrears,
          status: r.status,
          registrationType: r.registration_type,
          registrationUrl: r.registration_url,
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
      cgpa_note: string | null;
      drive_email: string | null;
      drive_date: string;
      deadline: string;
      max_arrears: number | null;
      status: string;
      registration_type: 'in_portal' | 'company_form';
      registration_url: string | null;
      company_link: string | null;
      no_link_provided: boolean;
    }>(
      `SELECT
         d.id::text AS id,
         d.company_id::text AS company_id,
         c.name AS company_name,
         d.title,
         d.description,
         d.location,
         d.package_details,
         d.cgpa_note,
         d.drive_email,
         d.drive_date::text AS drive_date,
         d.deadline::text AS deadline,
         d.max_arrears,
         d.status::text AS status,
         d.registration_type::text AS registration_type,
         d.registration_url,
         d.company_link,
         d.no_link_provided
       FROM drives d
       JOIN companies c ON c.id = d.company_id
       WHERE d.id = $1 AND d.deleted_at IS NULL`,
      [driveId],
    );
    const d = driveRes.rows[0];
    if (!d) {
      throw new AppError(404, 'Drive not found.');
    }

    const [deptsRes, batchesRes, roundsRes, attachmentsRes, matchRes, consentedRes, activityRes, images, nextSteps] =
      await Promise.all([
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
           AND (dr.max_arrears IS NULL OR s.arrears <= dr.max_arrears)`,
        [driveId],
      ),
      deps.db.query<{ total: string; missing_resume: string }>(
        `SELECT
           count(*)::text AS total,
           count(*) FILTER (WHERE sp.resume_file_id IS NULL)::text AS missing_resume
         FROM applications a
         JOIN drives dr ON dr.id = a.drive_id
         JOIN student_profiles sp ON sp.user_id = a.student_id
         LEFT JOIN drive_form_tracking ft ON ft.drive_id = a.drive_id AND ft.student_id = a.student_id
         WHERE a.drive_id = $1
           AND a.status <> 'withdrawn'
           AND (
             (dr.registration_type = 'in_portal' AND a.share_consent = TRUE)
             OR (dr.registration_type = 'company_form' AND ft.form_status IN ('submitted', 'confirmed') AND ft.share_consent = TRUE)
           )`,
        [driveId],
      ),
      deps.db.query<{ has_activity: boolean }>(
        `SELECT (
           EXISTS (SELECT 1 FROM applications WHERE drive_id = $1)
           OR EXISTS (SELECT 1 FROM drive_form_tracking WHERE drive_id = $1)
         ) AS has_activity`,
        [driveId],
      ),
      loadDriveImages(deps.db, driveId),
      loadDriveNextSteps(deps.db, driveId),
    ]);

    const publishWarnings = getDrivePublishWarnings({
      status: d.status,
      description: d.description,
      driveDate: d.drive_date,
      deadline: d.deadline,
      registrationType: d.registration_type,
      registrationUrl: d.registration_url,
      companyLink: d.company_link,
      noLinkProvided: d.no_link_provided,
    });

    res.status(200).json({
      drive: {
        id: d.id,
        companyId: d.company_id,
        companyName: d.company_name,
        title: d.title,
        description: d.description,
        location: d.location,
        packageDetails: d.package_details,
        cgpaNote: d.cgpa_note,
        driveEmail: d.drive_email,
        driveDate: d.drive_date,
        deadline: d.deadline,
        maxArrears: d.max_arrears,
        status: d.status,
        registrationType: d.registration_type,
        registrationUrl: d.registration_url,
        companyLink: d.company_link,
        noLinkProvided: d.no_link_provided,
        canChangeRegistrationType: !Boolean(activityRes.rows[0]?.has_activity),
        publishWarnings,
        matchingStudentCount: Number(matchRes.rows[0]!.count),
        consentedExportCount: Number(consentedRes.rows[0]!.total),
        consentedMissingResumeCount: Number(consentedRes.rows[0]!.missing_resume),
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
        images,
        nextSteps,
      },
    });
  });

  router.post('/drives', async (req, res) => {
    const input = createDriveSchema.parse(req.body);
    if (!isDeadlineBeforeDriveDateEndIst(input.deadline, input.driveDate)) {
      throw new AppError(
        400,
        'Registration deadline must be before the end of the drive date (India time).',
      );
    }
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
             company_id, title, description, location, package_details, cgpa_note, drive_email,
             drive_date, deadline, max_arrears, registration_type, registration_url,
             company_link, no_link_provided, status, created_by
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::registration_type, $12, $13, $14, 'draft', $15)
           RETURNING id::text AS id`,
          [
            input.companyId,
            input.title,
            input.description ?? null,
            input.location ?? null,
            input.packageDetails ?? null,
            input.cgpaNote ?? null,
            input.driveEmail ?? null,
            input.driveDate,
            input.deadline,
            input.maxArrears ?? null,
            input.registrationType,
            input.registrationType === 'company_form' ? input.registrationUrl ?? null : null,
            input.registrationType === 'in_portal' ? (input.noLinkProvided ? null : input.companyLink ?? null) : null,
            input.registrationType === 'in_portal' ? input.noLinkProvided : false,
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

  router.post('/drives/:id/eligibility-check', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.id, 'drive ID');
    const input = eligibilityCheckSchema.parse(req.body ?? {});

    const driveRes = await deps.db.query<{ max_arrears: number | null }>(
      'SELECT max_arrears FROM drives WHERE id = $1 AND deleted_at IS NULL',
      [driveId],
    );
    if (!driveRes.rows[0]) {
      throw new AppError(404, 'Drive not found.');
    }

    const [deptRes, batchRes] = await Promise.all([
      input.departmentIds !== undefined
        ? Promise.resolve({ rows: input.departmentIds.map((id) => ({ department_id: id })) })
        : deps.db.query<{ department_id: number }>(
            'SELECT department_id FROM drive_departments WHERE drive_id = $1',
            [driveId],
          ),
      input.batchYears !== undefined
        ? Promise.resolve({ rows: input.batchYears.map((y) => ({ batch_year: y })) })
        : deps.db.query<{ batch_year: number }>(
            'SELECT batch_year FROM drive_batches WHERE drive_id = $1',
            [driveId],
          ),
    ]);

    const affectedStudents = await findIneligibleRegisteredStudents(deps.db, driveId, {
      departmentIds: deptRes.rows.map((r) => r.department_id),
      batchYears: batchRes.rows.map((r) => r.batch_year),
      maxArrears:
        input.maxArrears !== undefined ? input.maxArrears : driveRes.rows[0].max_arrears,
    });

    res.status(200).json({
      canSave: affectedStudents.length === 0,
      affectedStudents,
    });
  });

  router.patch('/drives/:id', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.id, 'drive ID');
    const input = updateDriveSchema.parse(req.body);

    try {
      const updated = await deps.db.withTransaction(async (client) => {
        const existingRes = await client.query<{
          title: string;
          company_name: string;
          description: string | null;
          location: string | null;
          package_details: string | null;
          cgpa_note: string | null;
          drive_email: string | null;
          drive_date: string;
          deadline: string;
          max_arrears: number | null;
          status: string;
          registration_type: 'in_portal' | 'company_form';
          registration_url: string | null;
          company_link: string | null;
          no_link_provided: boolean;
        }>(
          `SELECT d.title, c.name AS company_name, d.description, d.location, d.package_details,
                  d.cgpa_note, d.drive_email,
                  d.drive_date::text AS drive_date, d.deadline::text AS deadline,
                  d.max_arrears, d.status::text AS status,
                  d.registration_type::text AS registration_type, d.registration_url,
                  d.company_link, d.no_link_provided
           FROM drives d
           JOIN companies c ON c.id = d.company_id
           WHERE d.id = $1 AND d.deleted_at IS NULL`,
          [driveId],
        );
        const existing = existingRes.rows[0];
        if (!existing) {
          throw new AppError(404, 'Drive not found.');
        }

        const nextRegType = input.registrationType ?? existing.registration_type;
        if (nextRegType !== existing.registration_type) {
          const activityRes = await client.query<{ has_activity: boolean }>(
            `SELECT (
               EXISTS (SELECT 1 FROM applications WHERE drive_id = $1)
               OR EXISTS (SELECT 1 FROM drive_form_tracking WHERE drive_id = $1)
             ) AS has_activity`,
            [driveId],
          );
          if (activityRes.rows[0]?.has_activity) {
            throw new AppError(
              409,
              'Cannot change registration type after students have registered or opened the form.',
            );
          }
        }

        const nextRegUrl =
          nextRegType === 'in_portal'
            ? null
            : input.registrationUrl !== undefined
              ? input.registrationUrl
              : existing.registration_url;
        if (nextRegType === 'company_form' && !nextRegUrl) {
          throw new AppError(400, 'Company form drives require an https:// registration link.');
        }

        const nextNoLink =
          nextRegType === 'company_form'
            ? false
            : input.noLinkProvided !== undefined
              ? input.noLinkProvided
              : existing.no_link_provided;
        const nextCompanyLink =
          nextRegType === 'company_form' || nextNoLink
            ? null
            : input.companyLink !== undefined
              ? input.companyLink
              : existing.company_link;

        const nextDescription =
          input.description !== undefined ? input.description : existing.description;
        const nextDriveDate = input.driveDate ?? existing.drive_date;
        const nextDeadline = input.deadline ?? existing.deadline;
        const nextMaxArrears =
          input.maxArrears !== undefined ? input.maxArrears : existing.max_arrears;

        if (
          (input.deadline !== undefined || input.driveDate !== undefined) &&
          !isDeadlineBeforeDriveDateEndIst(nextDeadline, nextDriveDate)
        ) {
          throw new AppError(
            400,
            'Registration deadline must be before the end of the drive date (India time).',
          );
        }

        // Rule 4: refuse eligibility changes that would disqualify active registered students.
        if (
          input.departmentIds !== undefined ||
          input.batchYears !== undefined ||
          input.maxArrears !== undefined
        ) {
          const [curDepts, curBatches] = await Promise.all([
            input.departmentIds !== undefined
              ? Promise.resolve({ rows: input.departmentIds.map((id) => ({ department_id: id })) })
              : client.query<{ department_id: number }>(
                  'SELECT department_id FROM drive_departments WHERE drive_id = $1',
                  [driveId],
                ),
            input.batchYears !== undefined
              ? Promise.resolve({ rows: input.batchYears.map((y) => ({ batch_year: y })) })
              : client.query<{ batch_year: number }>(
                  'SELECT batch_year FROM drive_batches WHERE drive_id = $1',
                  [driveId],
                ),
          ]);
          const affectedStudents = await findIneligibleRegisteredStudents(client, driveId, {
            departmentIds: curDepts.rows.map((r) => r.department_id),
            batchYears: curBatches.rows.map((r) => r.batch_year),
            maxArrears: nextMaxArrears,
          });
          if (affectedStudents.length > 0) {
            throw new AppError(
              409,
              `Cannot save eligibility change: ${affectedStudents.length} registered ${affectedStudents.length === 1 ? 'student' : 'students'} would become ineligible. Resolve these registrations or adjust the criteria first.`,
              {
                code: 'eligibility_conflict',
                details: { affectedStudents },
              },
            );
          }
        }

        const nextTitle = input.title ?? existing.title;
        await client.query(
          `UPDATE drives
           SET title = $2, description = $3, location = $4, package_details = $5,
               cgpa_note = $6, drive_email = $7, drive_date = $8, deadline = $9, max_arrears = $10,
               registration_type = $11::registration_type, registration_url = $12,
               company_link = $13, no_link_provided = $14
           WHERE id = $1`,
          [
            driveId,
            nextTitle,
            nextDescription,
            input.location !== undefined ? input.location : existing.location,
            input.packageDetails !== undefined ? input.packageDetails : existing.package_details,
            input.cgpaNote !== undefined ? input.cgpaNote : existing.cgpa_note,
            input.driveEmail !== undefined ? input.driveEmail : existing.drive_email,
            nextDriveDate,
            nextDeadline,
            nextMaxArrears,
            nextRegType,
            nextRegUrl,
            nextCompanyLink,
            nextNoLink,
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

        const driveDateChanged = nextDriveDate !== existing.drive_date;
        const deadlineChanged =
          new Date(nextDeadline).getTime() !== new Date(existing.deadline).getTime();

        let notifiedStudents = 0;
        let scheduleNotifiedStudents = 0;
        if (existing.status === 'published') {
          if (driveDateChanged || deadlineChanged) {
            const parts: string[] = [];
            if (driveDateChanged) {
              parts.push(`drive date changed to ${formatIndiaDate(nextDriveDate)}`);
            }
            if (deadlineChanged) {
              parts.push(`deadline changed to ${formatIndiaDateTime(nextDeadline)}`);
            }
            scheduleNotifiedStudents = await enqueueRegisteredStudentsNotification(client, {
              driveId,
              subject: `Schedule updated: ${existing.company_name} — ${nextTitle}`,
              message: `Schedule updated for ${existing.company_name} — ${nextTitle}: ${parts.join(' and ')}.`,
              eventKey: `drive_schedule_changed:${driveId}:${nextDriveDate}:${new Date(nextDeadline).toISOString()}`,
            });
          }

          const openCheck = await client.query<{ is_open: boolean }>(
            'SELECT (deadline >= now()) AS is_open FROM drives WHERE id = $1 AND deleted_at IS NULL',
            [driveId],
          );
          if (openCheck.rows[0]?.is_open) {
            notifiedStudents = await enqueueDrivePublishedNotifications(client, driveId);
          }
        }

        const warnings =
          existing.status === 'published'
            ? getDrivePublishWarnings({
                status: existing.status,
                description: nextDescription,
                driveDate: nextDriveDate,
                deadline: nextDeadline,
                registrationType: nextRegType,
                registrationUrl: nextRegUrl,
                companyLink: nextCompanyLink,
                noLinkProvided: nextNoLink,
              })
            : [];

        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'drive.updated',
          details: { driveId, notifiedStudents, scheduleNotifiedStudents, driveDateChanged, deadlineChanged },
        });
        return { id: driveId, notifiedStudents, scheduleNotifiedStudents, warnings };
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
      const existingRes = await client.query<{ status: string; title: string; company_name: string }>(
        `SELECT d.status::text AS status, d.title, c.name AS company_name
         FROM drives d
         JOIN companies c ON c.id = d.company_id
         WHERE d.id = $1 AND d.deleted_at IS NULL`,
        [driveId],
      );
      const currentRow = existingRes.rows[0];
      const current = currentRow?.status;
      if (!current || !currentRow) {
        throw new AppError(404, 'Drive not found.');
      }

      const allowedNext = ALLOWED_STATUS_TRANSITIONS.get(current);
      if (!allowedNext || !allowedNext.has(input.status)) {
        throw new AppError(400, `Cannot change drive status from ${current} to ${input.status}.`);
      }

      if (input.status === 'published') {
        const metaRes = await client.query<{
          description: string | null;
          drive_date: string | null;
          deadline: string | null;
          registration_type: 'in_portal' | 'company_form';
          registration_url: string | null;
          company_link: string | null;
          no_link_provided: boolean;
          depts: string;
          batches: string;
        }>(
          `SELECT
             d.description,
             d.drive_date::text AS drive_date,
             d.deadline::text AS deadline,
             d.registration_type::text AS registration_type,
             d.registration_url,
             d.company_link,
             d.no_link_provided,
             (SELECT count(*)::text FROM drive_departments WHERE drive_id = d.id) AS depts,
             (SELECT count(*)::text FROM drive_batches WHERE drive_id = d.id) AS batches
           FROM drives d
           WHERE d.id = $1 AND d.deleted_at IS NULL`,
          [driveId],
        );
        const meta = metaRes.rows[0]!;
        const errors = getDrivePublishWarnings({
          status: input.status,
          description: meta.description,
          driveDate: meta.drive_date,
          deadline: meta.deadline,
          registrationType: meta.registration_type,
          registrationUrl: meta.registration_url,
          companyLink: meta.company_link,
          noLinkProvided: meta.no_link_provided,
        });
        if (Number(meta.depts) === 0 || Number(meta.batches) === 0) {
          errors.push('Assign at least one course and one batch year before publishing.');
        }
        if (errors.length > 0) {
          throw new AppError(400, errors.join(' '));
        }
      }

      await client.query('UPDATE drives SET status = $2::drive_status WHERE id = $1', [
        driveId,
        input.status,
      ]);

      let notifiedStudents = 0;
      if (input.status === 'published') {
        notifiedStudents = await enqueueDrivePublishedNotifications(client, driveId);
      } else if (current === 'published' && input.status === 'cancelled') {
        notifiedStudents = await enqueueRegisteredStudentsNotification(client, {
          driveId,
          subject: `Drive cancelled: ${currentRow.company_name} — ${currentRow.title}`,
          message: `The drive ${currentRow.company_name} — ${currentRow.title} has been cancelled by the placement office.`,
          eventKey: `drive_cancelled:${driveId}`,
        });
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

  router.delete('/drives/:id', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.id, 'drive ID');
    const { notifiedStudents } = await softDeleteDrive(deps.db, {
      driveId,
      actorId: req.auth!.user.id,
    });
    res.status(200).json({
      message:
        notifiedStudents > 0
          ? `Drive deleted. ${notifiedStudents} registered student(s) notified.`
          : 'Drive deleted.',
      notifiedStudents,
    });
  });

  router.delete('/drives/:driveId/rounds/:roundId', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
    const roundId = parseBigIntIdString(req.params.roundId, 'round ID');
    const result = await softDeleteRound(deps.db, {
      driveId,
      roundId,
      actorId: req.auth!.user.id,
    });
    res.status(200).json({ message: 'Round deleted.', ...result });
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
           WHERE drive_id = $1 AND deleted_at IS NULL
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
      await assertFileIsClean({
        scanner,
        buffer: req.file!.buffer,
        label: 'attachment',
        db: deps.db,
        actorId: req.auth!.user.id,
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

  // --- Optional Drive Images (up to 5 PNG/JPEG/WebP, max 4 MB each) ---
  router.post(
    '/drives/:id/images',
    driveImageUpload.single('file'),
    async (req, res) => {
      const driveId = parseBigIntIdString(req.params.id, 'drive ID');

      const driveCheck = await deps.db.query<{ count: string }>(
        `SELECT (
           SELECT count(*)::text FROM drive_images WHERE drive_id = $1 AND deleted_at IS NULL
         ) AS count
         FROM drives
         WHERE id = $1 AND deleted_at IS NULL`,
        [driveId],
      );
      if (!driveCheck.rows[0]) {
        throw new AppError(404, 'Drive not found.');
      }
      if (Number(driveCheck.rows[0].count) >= MAX_DRIVE_IMAGES) {
        throw new AppError(400, `A drive can have at most ${MAX_DRIVE_IMAGES} images.`);
      }

      const validated = validateUploadedFile({
        file: req.file,
        allowedTypes: ['png', 'jpeg', 'webp'],
        maxBytes: deps.maxDriveImageBytes,
        label: 'drive image',
      });
      await assertFileIsClean({
        scanner,
        buffer: req.file!.buffer,
        label: 'drive image',
        db: deps.db,
        actorId: req.auth!.user.id,
      });

      await deps.storage.put(validated.storageKey, req.file!.buffer);
      try {
        const image = await deps.db.withTransaction(async (client) => {
          const countRes = await client.query<{ count: string }>(
            'SELECT count(*)::text AS count FROM drive_images WHERE drive_id = $1 AND deleted_at IS NULL',
            [driveId],
          );
          if (Number(countRes.rows[0]!.count) >= MAX_DRIVE_IMAGES) {
            throw new AppError(400, `A drive can have at most ${MAX_DRIVE_IMAGES} images.`);
          }

          const fileRes = await client.query<{ id: string }>(
            `INSERT INTO stored_files (
               storage_key, original_name, mime_type, size_bytes, sha256,
               purpose, owner_id, drive_id
             )
             VALUES ($1, $2, $3, $4, $5, 'drive_image', $6, $7)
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

          const imgRes = await client.query<{ id: string }>(
            `INSERT INTO drive_images (drive_id, file_id, sort_order)
             VALUES ($1, $2, $3)
             RETURNING id::text AS id`,
            [driveId, fileId, Number(countRes.rows[0]!.count)],
          );

          await writeAuditLog(client, {
            actorId: req.auth!.user.id,
            action: 'drive.image_uploaded',
            details: { driveId, imageId: imgRes.rows[0]!.id, fileId },
          });

          return {
            id: imgRes.rows[0]!.id,
            fileId,
            url: `/api/files/${fileId}?inline=1`,
            fileName: validated.originalName,
          };
        });

        res.status(201).json({ image });
      } catch (err) {
        await deps.storage.delete(validated.storageKey);
        throw err;
      }
    },
  );

  router.delete('/drives/:id/images/:imageId', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.id, 'drive ID');
    const imageId = parseBigIntIdString(req.params.imageId, 'image ID');

    await deps.db.withTransaction(async (client) => {
      const imgRes = await client.query<{ id: string; file_id: string }>(
        `SELECT id::text AS id, file_id::text AS file_id
         FROM drive_images
         WHERE id = $1 AND drive_id = $2 AND deleted_at IS NULL
         FOR UPDATE`,
        [imageId, driveId],
      );
      if (!imgRes.rows[0]) {
        throw new AppError(404, 'Image not found.');
      }

      await client.query('UPDATE drive_images SET deleted_at = now() WHERE id = $1', [imageId]);
      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: 'drive.image_deleted',
        details: { driveId, imageId, fileId: imgRes.rows[0].file_id },
      });
    });

    res.status(200).json({ message: 'Image removed.' });
  });

  // --- Next steps (visible only to active registered / submitted / confirmed students & staff) ---
  router.put('/drives/:id/next-steps', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.id, 'drive ID');
    const input = upsertNextStepsSchema.parse(req.body);

    const result = await deps.db.withTransaction(async (client) => {
      const driveRes = await client.query<{ title: string; company_name: string }>(
        `SELECT d.title, c.name AS company_name
         FROM drives d
         JOIN companies c ON c.id = d.company_id
         WHERE d.id = $1 AND d.deleted_at IS NULL`,
        [driveId],
      );
      const drive = driveRes.rows[0];
      if (!drive) {
        throw new AppError(404, 'Drive not found.');
      }

      const existingRes = await client.query<{ revision: number }>(
        'SELECT revision FROM drive_next_steps WHERE drive_id = $1 FOR UPDATE',
        [driveId],
      );
      const isUpdate = Boolean(existingRes.rows[0]);
      const nextRevision = isUpdate ? existingRes.rows[0]!.revision + 1 : 1;

      await client.query(
        `INSERT INTO drive_next_steps (drive_id, instructions, link_url, revision, updated_by)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (drive_id)
         DO UPDATE SET
           instructions = EXCLUDED.instructions,
           link_url = EXCLUDED.link_url,
           revision = EXCLUDED.revision,
           updated_at = now(),
           updated_by = EXCLUDED.updated_by`,
        [driveId, input.instructions, input.linkUrl ?? null, nextRevision, req.auth!.user.id],
      );

      let notifiedStudents = 0;
      if (input.notifyStudents) {
        notifiedStudents = await enqueueNextStepsNotifications(client, {
          driveId,
          revision: nextRevision,
          companyName: drive.company_name,
          driveTitle: drive.title,
          isUpdate,
        });
      }

      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: isUpdate ? 'drive.next_steps_updated' : 'drive.next_steps_posted',
        details: {
          driveId,
          revision: nextRevision,
          notifyStudents: input.notifyStudents,
          notifiedStudents,
        },
      });

      const nextSteps = await loadDriveNextSteps(client, driveId);
      return { nextSteps, notifiedStudents };
    });

    res.status(200).json(result);
  });

  router.delete('/drives/:id/next-steps', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.id, 'drive ID');

    await deps.db.withTransaction(async (client) => {
      const delRes = await client.query(
        'DELETE FROM drive_next_steps WHERE drive_id = $1 RETURNING drive_id',
        [driveId],
      );
      if (!delRes.rows[0]) {
        throw new AppError(404, 'Next steps not found.');
      }
      await client.query(
        'UPDATE drive_next_step_images SET deleted_at = now() WHERE drive_id = $1 AND deleted_at IS NULL',
        [driveId],
      );
      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: 'drive.next_steps_deleted',
        details: { driveId },
      });
    });

    res.status(200).json({ message: 'Next steps removed.' });
  });

  router.post(
    '/drives/:id/next-steps/images',
    driveImageUpload.single('file'),
    async (req, res) => {
      const driveId = parseBigIntIdString(req.params.id, 'drive ID');

      const driveCheck = await deps.db.query<{ count: string }>(
        `SELECT (
           SELECT count(*)::text FROM drive_next_step_images WHERE drive_id = $1 AND deleted_at IS NULL
         ) AS count
         FROM drives
         WHERE id = $1 AND deleted_at IS NULL`,
        [driveId],
      );
      if (!driveCheck.rows[0]) {
        throw new AppError(404, 'Drive not found.');
      }
      if (Number(driveCheck.rows[0].count) >= MAX_NEXT_STEP_IMAGES) {
        throw new AppError(
          400,
          `Next steps can have at most ${MAX_NEXT_STEP_IMAGES} images.`,
        );
      }

      const validated = validateUploadedFile({
        file: req.file,
        allowedTypes: ['png', 'jpeg', 'webp'],
        maxBytes: deps.maxDriveImageBytes,
        label: 'Next steps image',
      });
      await assertFileIsClean({
        scanner,
        buffer: req.file!.buffer,
        label: 'Next steps image',
        db: deps.db,
        actorId: req.auth!.user.id,
      });

      await deps.storage.put(validated.storageKey, req.file!.buffer);
      try {
        const image = await deps.db.withTransaction(async (client) => {
          const countRes = await client.query<{ count: string }>(
            'SELECT count(*)::text AS count FROM drive_next_step_images WHERE drive_id = $1 AND deleted_at IS NULL',
            [driveId],
          );
          if (Number(countRes.rows[0]!.count) >= MAX_NEXT_STEP_IMAGES) {
            throw new AppError(
              400,
              `Next steps can have at most ${MAX_NEXT_STEP_IMAGES} images.`,
            );
          }

          const fileRes = await client.query<{ id: string }>(
            `INSERT INTO stored_files (
               storage_key, original_name, mime_type, size_bytes, sha256,
               purpose, owner_id, drive_id
             )
             VALUES ($1, $2, $3, $4, $5, 'next_step_image', $6, $7)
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

          const imgRes = await client.query<{ id: string }>(
            `INSERT INTO drive_next_step_images (drive_id, file_id, sort_order)
             VALUES ($1, $2, $3)
             RETURNING id::text AS id`,
            [driveId, fileId, Number(countRes.rows[0]!.count)],
          );

          await writeAuditLog(client, {
            actorId: req.auth!.user.id,
            action: 'drive.next_steps_image_uploaded',
            details: { driveId, imageId: imgRes.rows[0]!.id, fileId },
          });

          return {
            id: imgRes.rows[0]!.id,
            fileId,
            url: `/api/files/${fileId}?inline=1`,
            fileName: validated.originalName,
          };
        });

        res.status(201).json({ image });
      } catch (err) {
        await deps.storage.delete(validated.storageKey);
        throw err;
      }
    },
  );

  router.delete('/drives/:id/next-steps/images/:imageId', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.id, 'drive ID');
    const imageId = parseBigIntIdString(req.params.imageId, 'image ID');

    await deps.db.withTransaction(async (client) => {
      const imgRes = await client.query<{ id: string; file_id: string }>(
        `SELECT id::text AS id, file_id::text AS file_id
         FROM drive_next_step_images
         WHERE id = $1 AND drive_id = $2 AND deleted_at IS NULL
         FOR UPDATE`,
        [imageId, driveId],
      );
      if (!imgRes.rows[0]) {
        throw new AppError(404, 'Image not found.');
      }

      await client.query('UPDATE drive_next_step_images SET deleted_at = now() WHERE id = $1', [
        imageId,
      ]);
      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: 'drive.next_steps_image_deleted',
        details: { driveId, imageId, fileId: imgRes.rows[0].file_id },
      });
    });

    res.status(200).json({ message: 'Image removed.' });
  });

  // --- Round Results: CSV preview/confirm, single correction, and deletion ---
  router.post(
    '/drives/:driveId/rounds/:roundId/results/preview',
    csvUpload.single('file'),
    async (req, res) => {
      const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
      const roundId = parseBigIntIdString(req.params.roundId, 'round ID');
      const csvBuffer = validateCsvFile({ file: req.file, maxBytes: deps.maxCsvBytes });
      await assertFileIsClean({
        scanner,
        buffer: csvBuffer,
        label: 'results CSV',
        db: deps.db,
        actorId: req.auth!.user.id,
      });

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
      await assertFileIsClean({
        scanner,
        buffer: csvBuffer,
        label: 'results CSV',
        db: deps.db,
        actorId: req.auth!.user.id,
      });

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
          const driveStatusRes = await client.query<{ status: string; deleted_at: string | null }>(
            'SELECT status::text AS status, deleted_at::text AS deleted_at FROM drives WHERE id = $1',
            [driveId],
          );
          const driveRow = driveStatusRes.rows[0];
          if (!driveRow || driveRow.deleted_at !== null) {
            throw new AppError(404, 'Drive not found.');
          }
          if (driveRow.status !== 'published' && driveRow.status !== 'closed') {
            throw new AppError(400, 'Results can only be managed for published or closed drives.');
          }

          const roundRes = await client.query<{ id: string; round_no: number }>(
            'SELECT id::text AS id, round_no FROM drive_rounds WHERE id = $1 AND drive_id = $2 AND deleted_at IS NULL',
            [roundId, driveId],
          );
          const targetRound = roundRes.rows[0];
          if (!targetRound) {
            throw new AppError(404, 'Round not found for this drive.');
          }

          const appRes = await client.query<{
            status: string;
            registration_type: 'in_portal' | 'company_form';
            form_status: string | null;
          }>(
            `SELECT a.status::text AS status,
                    d.registration_type::text AS registration_type,
                    ft.form_status::text AS form_status
             FROM applications a
             JOIN drives d ON d.id = a.drive_id
             LEFT JOIN drive_form_tracking ft ON ft.drive_id = a.drive_id AND ft.student_id = a.student_id
             WHERE a.id = $1 AND a.drive_id = $2`,
            [applicationId, driveId],
          );
          const appRow = appRes.rows[0];
          if (!appRow) {
            throw new AppError(404, 'Application not found for this drive.');
          }
          if (appRow.status === 'withdrawn') {
            throw new AppError(400, 'Cannot record results for a withdrawn application.');
          }
          if (
            appRow.registration_type === 'company_form' &&
            appRow.form_status !== 'submitted' &&
            appRow.form_status !== 'confirmed'
          ) {
            throw new AppError(
              400,
              'Results can only be recorded for Submitted or Confirmed students on company form drives.',
            );
          }

          // Rule 6a: all earlier active rounds must be cleared first.
          const earlierRes = await client.query<{
            round_no: number;
            name: string;
            outcome: string | null;
          }>(
            `SELECT dr.round_no, dr.name, rr.outcome::text AS outcome
             FROM drive_rounds dr
             LEFT JOIN round_results rr
               ON rr.round_id = dr.id AND rr.application_id = $2 AND rr.deleted_at IS NULL
             WHERE dr.drive_id = $1 AND dr.deleted_at IS NULL AND dr.round_no < $3
             ORDER BY dr.round_no ASC`,
            [driveId, applicationId, targetRound.round_no],
          );
          const missingEarlier = earlierRes.rows.filter((r) => r.outcome !== 'cleared');
          if (missingEarlier.length > 0) {
            const labels = missingEarlier.map(
              (r) => `Round ${r.round_no} (${r.name}: ${r.outcome ?? 'no result'})`,
            );
            throw new AppError(
              400,
              `Earlier round(s) must be cleared first: ${labels.join(', ')}.`,
            );
          }

          // Rule 6b: cannot change an earlier round to not_cleared/absent while later round results exist.
          if (input.outcome !== 'cleared') {
            const laterRes = await client.query<{ round_no: number; name: string }>(
              `SELECT dr.round_no, dr.name
               FROM round_results rr
               JOIN drive_rounds dr ON dr.id = rr.round_id
               WHERE rr.drive_id = $1
                 AND rr.application_id = $2
                 AND rr.deleted_at IS NULL
                 AND dr.deleted_at IS NULL
                 AND dr.round_no > $3
               ORDER BY dr.round_no ASC`,
              [driveId, applicationId, targetRound.round_no],
            );
            if (laterRes.rows.length > 0) {
              const labels = laterRes.rows.map((r) => `Round ${r.round_no} (${r.name})`);
              throw new AppError(
                409,
                `Cannot change Round ${targetRound.round_no} to ${input.outcome} while later round result(s) exist (${labels.join(', ')}). Delete those later round results first.`,
              );
            }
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
        const driveStatusRes = await client.query<{ status: string; deleted_at: string | null }>(
          'SELECT status::text AS status, deleted_at::text AS deleted_at FROM drives WHERE id = $1',
          [driveId],
        );
        const driveRow = driveStatusRes.rows[0];
        if (!driveRow || driveRow.deleted_at !== null) {
          throw new AppError(404, 'Drive not found.');
        }
        if (driveRow.status !== 'published' && driveRow.status !== 'closed') {
          throw new AppError(400, 'Results can only be managed for published or closed drives.');
        }

        const roundRes = await client.query<{ round_no: number }>(
          'SELECT round_no FROM drive_rounds WHERE id = $1 AND drive_id = $2 AND deleted_at IS NULL',
          [roundId, driveId],
        );
        const targetRound = roundRes.rows[0];
        if (!targetRound) {
          throw new AppError(404, 'Round not found for this drive.');
        }

        const laterRes = await client.query<{ round_no: number; name: string }>(
          `SELECT dr.round_no, dr.name
           FROM round_results rr
           JOIN drive_rounds dr ON dr.id = rr.round_id
           WHERE rr.drive_id = $1
             AND rr.application_id = $2
             AND rr.deleted_at IS NULL
             AND dr.deleted_at IS NULL
             AND dr.round_no > $3
           ORDER BY dr.round_no ASC`,
          [driveId, applicationId, targetRound.round_no],
        );
        if (laterRes.rows.length > 0) {
          const labels = laterRes.rows.map((r) => `Round ${r.round_no} (${r.name})`);
          throw new AppError(
            409,
            `Cannot delete Round ${targetRound.round_no} result while later round result(s) exist (${labels.join(', ')}). Delete those later round results first.`,
          );
        }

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
      `SELECT count(*)::text AS count
       FROM applications a
       JOIN drives d ON d.id = a.drive_id
       LEFT JOIN drive_form_tracking ft ON ft.drive_id = a.drive_id AND ft.student_id = a.student_id
       WHERE a.drive_id = $1
         AND (d.registration_type = 'in_portal' OR ft.form_status IN ('submitted', 'confirmed'))`,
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
      cgpa: string | null;
      arrears: number;
      status: string;
      form_status: string | null;
      share_consent: boolean;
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
         ft.form_status::text AS form_status,
         CASE WHEN d.registration_type = 'company_form' THEN COALESCE(ft.share_consent, FALSE) ELSE a.share_consent END AS share_consent,
         sp.resume_file_id::text AS resume_file_id,
         a.applied_at::text AS applied_at
       FROM applications a
       JOIN drives d ON d.id = a.drive_id
       JOIN users u ON u.id = a.student_id
       JOIN student_profiles sp ON sp.user_id = u.id
       JOIN departments dep ON dep.id = u.department_id
       LEFT JOIN drive_form_tracking ft ON ft.drive_id = a.drive_id AND ft.student_id = a.student_id
       WHERE a.drive_id = $1
         AND (d.registration_type = 'in_portal' OR ft.form_status IN ('submitted', 'confirmed'))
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
          cgpa: r.cgpa !== null ? Number(r.cgpa) : null,
          arrears: r.arrears,
          status: r.status,
          formStatus: r.form_status,
          shareConsent: r.share_consent,
          resumeFileId: r.resume_file_id,
          appliedAt: r.applied_at,
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  // --- Company Form Submissions Tracking, Confirm/Reject, CSV Match, and Exports ---
  router.get('/drives/:driveId/form-submissions', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
    const pagination = parsePagination(req.query);
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';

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

    const filterSql =
      statusFilter === 'not_submitted'
        ? "AND (ft.form_status IS NULL OR ft.form_status IN ('link_opened', 'rejected'))"
        : ['link_opened', 'submitted', 'confirmed', 'rejected'].includes(statusFilter)
          ? `AND ft.form_status = '${statusFilter}'::form_tracking_status`
          : statusFilter === 'not_registered'
            ? 'AND ft.form_status IS NULL'
            : '';

    const baseWhere = `
      u.role = 'student'
      AND u.is_active
      AND u.deleted_at IS NULL
      AND (
        (
          EXISTS (SELECT 1 FROM drive_departments dd WHERE dd.drive_id = $1 AND dd.department_id = u.department_id)
          AND EXISTS (SELECT 1 FROM drive_batches db WHERE db.drive_id = $1 AND db.batch_year = sp.batch_year)
          AND ($2::int IS NULL OR sp.arrears <= $2::int)
        )
        OR ft.id IS NOT NULL
        OR a.id IS NOT NULL
      )
      ${filterSql}
    `;

    const totalRes = await deps.db.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM users u
       JOIN student_profiles sp ON sp.user_id = u.id
       LEFT JOIN drive_form_tracking ft ON ft.drive_id = $1 AND ft.student_id = u.id
       LEFT JOIN applications a ON a.drive_id = $1 AND a.student_id = u.id
       WHERE ${baseWhere}`,
      [driveId, drive.max_arrears],
    );

    const rowsRes = await deps.db.query<{
      student_id: string;
      name: string;
      email: string;
      register_no: string;
      department_name: string;
      department_stream: 'aided' | 'unaided';
      batch_year: number;
      form_status: string | null;
      proof_file_id: string | null;
      rejection_reason: string | null;
      share_consent: boolean | null;
      submitted_at: string | null;
      reviewed_at: string | null;
      confirmed_via: string | null;
      application_id: string | null;
      application_status: string | null;
    }>(
      `SELECT
         u.id::text AS student_id,
         u.name,
         u.email,
         sp.register_no,
         dep.name AS department_name,
         dep.stream::text AS department_stream,
         sp.batch_year,
         ft.form_status::text AS form_status,
         ft.proof_file_id::text AS proof_file_id,
         ft.rejection_reason,
         ft.share_consent,
         ft.submitted_at::text AS submitted_at,
         ft.reviewed_at::text AS reviewed_at,
         ft.confirmed_via,
         a.id::text AS application_id,
         a.status::text AS application_status
       FROM users u
       JOIN student_profiles sp ON sp.user_id = u.id
       JOIN departments dep ON dep.id = u.department_id
       LEFT JOIN drive_form_tracking ft ON ft.drive_id = $1 AND ft.student_id = u.id
       LEFT JOIN applications a ON a.drive_id = $1 AND a.student_id = u.id
       WHERE ${baseWhere}
       ORDER BY
         CASE ft.form_status
           WHEN 'submitted' THEN 0
           WHEN 'rejected' THEN 1
           WHEN 'confirmed' THEN 2
           WHEN 'link_opened' THEN 3
           ELSE 4
         END,
         sp.register_no ASC
       LIMIT $3 OFFSET $4`,
      [driveId, drive.max_arrears, pagination.limit, pagination.offset],
    );

    res.status(200).json({
      registrationType: drive.registration_type,
      ...buildPaginated(
        rowsRes.rows.map((r) => ({
          studentId: r.student_id,
          name: r.name,
          email: r.email,
          registerNo: r.register_no,
          departmentName: r.department_name,
          departmentStream: r.department_stream,
          batchYear: r.batch_year,
          formStatus: r.form_status ?? 'not_registered',
          proofFileId: r.proof_file_id,
          proofUrl: r.proof_file_id ? `/api/files/${r.proof_file_id}?inline=1` : null,
          rejectionReason: r.rejection_reason,
          shareConsent: Boolean(r.share_consent),
          submittedAt: r.submitted_at,
          reviewedAt: r.reviewed_at,
          confirmedVia: r.confirmed_via,
          applicationId: r.application_id,
          applicationStatus: r.application_status,
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    });
  });

  // Company applicant CSV preview & confirm (works after deadline and when closed; never assumes consent).
  // Registered BEFORE /:studentId/confirm so "import" is never captured as :studentId.
  router.post(
    '/drives/:driveId/form-submissions/import/preview',
    csvUpload.single('file'),
    async (req, res) => {
      const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
      const csvBuffer = validateCsvFile({ file: req.file, maxBytes: deps.maxCsvBytes });
      await assertFileIsClean({
        scanner,
        buffer: csvBuffer,
        label: 'company applicant CSV',
        db: deps.db,
        actorId: req.auth!.user.id,
      });
      const preview = await deps.db.withTransaction((client) =>
        previewCompanyFormCsv(client, { driveId, csvBuffer, maxRows: deps.maxCsvRows }),
      );
      res.status(200).json(preview);
    },
  );

  router.post(
    '/drives/:driveId/form-submissions/import/confirm',
    csvUpload.single('file'),
    async (req, res) => {
      const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
      const csvBuffer = validateCsvFile({ file: req.file, maxBytes: deps.maxCsvBytes });
      await assertFileIsClean({
        scanner,
        buffer: csvBuffer,
        label: 'company applicant CSV',
        db: deps.db,
        actorId: req.auth!.user.id,
      });

      const summary = await deps.db.withTransaction(async (client) => {
        await client.query("SET LOCAL placement.staff_confirm = 'on'");

        const preview = await previewCompanyFormCsv(client, {
          driveId,
          csvBuffer,
          maxRows: deps.maxCsvRows,
        });
        if (!preview.canConfirm) {
          throw new AppError(
            400,
            'Company applicant import aborted because mismatches were found. Nothing was saved.',
            { code: 'company_csv_mismatch', details: preview },
          );
        }

        const driveMeta = await client.query<{ title: string; company_name: string }>(
          'SELECT d.title, c.name AS company_name FROM drives d JOIN companies c ON c.id = d.company_id WHERE d.id = $1',
          [driveId],
        );
        const drive = driveMeta.rows[0]!;

        for (const match of preview.matches) {
          if (match.willCreateApplication) {
            // Do NOT assume share_consent for students confirmed via company CSV.
            await client.query(
              'INSERT INTO applications (drive_id, student_id, share_consent) VALUES ($1, $2, FALSE)',
              [driveId, match.studentId],
            );
          }

          await client.query(
            `INSERT INTO drive_form_tracking (
               drive_id, student_id, form_status, share_consent,
               reviewed_by, reviewed_at, rejection_reason, confirmed_via
             )
             VALUES ($1, $2, 'confirmed', FALSE, $3, now(), NULL, 'csv')
             ON CONFLICT (drive_id, student_id)
             DO UPDATE SET
               form_status = 'confirmed',
               reviewed_by = $3,
               reviewed_at = now(),
               rejection_reason = NULL,
               confirmed_via = 'csv'`,
            [driveId, match.studentId, req.auth!.user.id],
          );

          await enqueueNotification(client, {
            userId: match.studentId,
            driveId,
            subject: `Registration confirmed: ${drive.company_name} — ${drive.title}`,
            message: `Your registration for ${drive.company_name} (${drive.title}) was confirmed against the company applicant list.`,
            eventKey: `form_confirmed_csv:${driveId}:${match.studentId}`,
          });
        }

        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'form.csv_imported',
          details: { driveId, confirmedCount: preview.matches.length },
        });

        return { confirmedCount: preview.matches.length };
      });

      res.status(200).json({
        confirmedCount: summary.confirmedCount,
        message: `Confirmed ${summary.confirmedCount} student registrations.`,
      });
    },
  );

  // Manual confirm works after the deadline and when the drive is closed.
  router.post('/drives/:driveId/form-submissions/:studentId/confirm', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
    const studentId = parseBigIntIdString(req.params.studentId, 'student ID');

    try {
      await deps.db.withTransaction(async (client) => {
        await client.query("SET LOCAL placement.staff_confirm = 'on'");

        const driveRes = await client.query<{
          title: string;
          company_name: string;
          registration_type: 'in_portal' | 'company_form';
          status: string;
        }>(
          `SELECT d.title, c.name AS company_name, d.registration_type::text AS registration_type, d.status::text AS status
           FROM drives d
           JOIN companies c ON c.id = d.company_id
           WHERE d.id = $1 AND d.deleted_at IS NULL`,
          [driveId],
        );
        const drive = driveRes.rows[0];
        if (!drive) {
          throw new AppError(404, 'Drive not found.');
        }
        if (drive.registration_type !== 'company_form') {
          throw new AppError(400, 'This drive uses in-portal registration.');
        }
        if (drive.status !== 'published' && drive.status !== 'closed') {
          throw new AppError(400, 'Cannot confirm submissions on a draft or cancelled drive.');
        }

        const existingApp = await client.query<{ id: string; status: string }>(
          'SELECT id::text AS id, status::text AS status FROM applications WHERE drive_id = $1 AND student_id = $2',
          [driveId, studentId],
        );
        if (existingApp.rows[0]?.status === 'withdrawn') {
          throw new AppError(409, 'This student has withdrawn from the drive.');
        }
        if (!existingApp.rows[0]) {
          // DB trigger verifies eligibility (course, batch, arrears, active student) while permitting post-deadline/closed confirm.
          await client.query(
            'INSERT INTO applications (drive_id, student_id, share_consent) VALUES ($1, $2, FALSE)',
            [driveId, studentId],
          );
        }

        await client.query(
          `INSERT INTO drive_form_tracking (
             drive_id, student_id, form_status, reviewed_by, reviewed_at, rejection_reason, confirmed_via
           )
           VALUES ($1, $2, 'confirmed', $3, now(), NULL, 'manual')
           ON CONFLICT (drive_id, student_id)
           DO UPDATE SET
             form_status = 'confirmed',
             reviewed_by = $3,
             reviewed_at = now(),
             rejection_reason = NULL,
             confirmed_via = 'manual'`,
          [driveId, studentId, req.auth!.user.id],
        );

        await enqueueNotification(client, {
          userId: studentId,
          driveId,
          subject: `Registration confirmed: ${drive.company_name} — ${drive.title}`,
          message: `Your company form submission for ${drive.company_name} (${drive.title}) has been confirmed by the Placement Office.`,
          eventKey: `form_confirmed:${driveId}:${studentId}:${Date.now()}`,
        });

        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'form.confirmed',
          details: { driveId, studentId, confirmedVia: 'manual' },
        });
      });

      res.status(200).json({ formStatus: 'confirmed', message: 'Submission confirmed.' });
    } catch (err) {
      if (getPgErrorCode(err) === 'P0001') {
        throw new AppError(400, err instanceof Error ? err.message : 'Student is not eligible for this drive.');
      }
      throw err;
    }
  });

  // Reject with a required reason so the student can resubmit (48h grace if first submit was on time).
  router.post('/drives/:driveId/form-submissions/:studentId/reject', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
    const studentId = parseBigIntIdString(req.params.studentId, 'student ID');
    const input = rejectFormSchema.parse(req.body);

    await deps.db.withTransaction(async (client) => {
      const driveRes = await client.query<{
        title: string;
        company_name: string;
        registration_type: 'in_portal' | 'company_form';
        deadline_passed: boolean;
      }>(
        `SELECT d.title, c.name AS company_name,
                d.registration_type::text AS registration_type,
                (d.deadline < now()) AS deadline_passed
         FROM drives d
         JOIN companies c ON c.id = d.company_id
         WHERE d.id = $1 AND d.deleted_at IS NULL`,
        [driveId],
      );
      const drive = driveRes.rows[0];
      if (!drive) {
        throw new AppError(404, 'Drive not found.');
      }
      if (drive.registration_type !== 'company_form') {
        throw new AppError(400, 'This drive uses in-portal registration.');
      }

      const appRes = await client.query<{ id: string; status: string }>(
        'SELECT id::text AS id, status::text AS status FROM applications WHERE drive_id = $1 AND student_id = $2',
        [driveId, studentId],
      );
      if (appRes.rows[0]?.status === 'withdrawn') {
        throw new AppError(409, 'This student has withdrawn from the drive.');
      }
      if (appRes.rows[0]) {
        const hasResults = await client.query(
          'SELECT 1 FROM round_results WHERE application_id = $1 AND drive_id = $2 AND deleted_at IS NULL LIMIT 1',
          [appRes.rows[0].id, driveId],
        );
        if (hasResults.rows[0]) {
          throw new AppError(
            409,
            'Cannot reject a submission that already has round results recorded.',
          );
        }
      }

      const trackRes = await client.query<{ id: string; on_time: boolean }>(
        `SELECT ft.id::text AS id,
                (ft.first_submitted_at IS NOT NULL AND ft.first_submitted_at <= d.deadline) AS on_time
         FROM drive_form_tracking ft
         JOIN drives d ON d.id = ft.drive_id
         WHERE ft.drive_id = $1 AND ft.student_id = $2`,
        [driveId, studentId],
      );
      if (!trackRes.rows[0]) {
        throw new AppError(404, 'No company form submission found for this student.');
      }

      await client.query(
        `UPDATE drive_form_tracking
         SET form_status = 'rejected',
             reviewed_by = $3,
             reviewed_at = now(),
             rejection_reason = $4,
             confirmed_via = NULL
         WHERE drive_id = $1 AND student_id = $2`,
        [driveId, studentId, req.auth!.user.id, input.reason],
      );

      const graceNote = trackRes.rows[0].on_time
        ? ' Because your first submission was on time, you can resubmit within 48 hours of this rejection.'
        : drive.deadline_passed
          ? ''
          : ' Please resubmit before the drive deadline.';

      await enqueueNotification(client, {
        userId: studentId,
        driveId,
        subject: `Submission needs attention: ${drive.company_name} — ${drive.title}`,
        message: `Your company form proof for ${drive.company_name} (${drive.title}) was rejected. Reason: ${input.reason}.${graceNote}`,
        eventKey: `form_rejected:${driveId}:${studentId}:${Date.now()}`,
      });

      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: 'form.rejected',
        details: { driveId, studentId, reason: input.reason },
      });
    });

    res.status(200).json({ formStatus: 'rejected', message: 'Submission rejected.' });
  });

  // Export consenting registered students as formula-safe CSV.
  router.get('/drives/:driveId/export/students.csv', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');

    const driveRes = await deps.db.query<{
      title: string;
      company_name: string;
      registration_type: 'in_portal' | 'company_form';
    }>(
      `SELECT d.title, c.name AS company_name, d.registration_type::text AS registration_type
       FROM drives d
       JOIN companies c ON c.id = d.company_id
       WHERE d.id = $1 AND d.deleted_at IS NULL`,
      [driveId],
    );
    const drive = driveRes.rows[0];
    if (!drive) {
      throw new AppError(404, 'Drive not found.');
    }

    const rowsRes = await deps.db.query<{
      name: string;
      register_no: string;
      email: string;
      department_name: string;
      department_stream: 'aided' | 'unaided';
      batch_year: number;
      resume_file_id: string | null;
      resume_name: string | null;
    }>(
      `SELECT
         u.name,
         sp.register_no,
         u.email,
         dep.name AS department_name,
         dep.stream::text AS department_stream,
         sp.batch_year,
         sp.resume_file_id::text AS resume_file_id,
         sf.original_name AS resume_name
       FROM applications a
       JOIN users u ON u.id = a.student_id
       JOIN student_profiles sp ON sp.user_id = u.id
       JOIN departments dep ON dep.id = u.department_id
       LEFT JOIN drive_form_tracking ft ON ft.drive_id = a.drive_id AND ft.student_id = a.student_id
       LEFT JOIN stored_files sf ON sf.id = sp.resume_file_id
       WHERE a.drive_id = $1
         AND a.status <> 'withdrawn'
         AND u.deleted_at IS NULL
         AND (
           ($2::text = 'in_portal' AND a.share_consent = TRUE)
           OR ($2::text = 'company_form' AND ft.form_status IN ('submitted', 'confirmed') AND ft.share_consent = TRUE)
         )
       ORDER BY sp.register_no ASC`,
      [driveId, drive.registration_type],
    );

    const csv = buildCsv(
      ['name', 'register_no', 'email', 'course', 'stream', 'batch_year', 'resume_file'],
      rowsRes.rows.map((r) => {
        const resumeFile = r.resume_file_id
          ? `${sanitizeOriginalFilename(r.register_no)}_${sanitizeOriginalFilename(r.resume_name || 'resume.pdf')}`
          : '';
        return [
          r.name,
          r.register_no,
          r.email,
          r.department_name.replace(/\s*\((Aided|Unaided)\)\s*$/i, '').trim(),
          r.department_stream,
          r.batch_year,
          resumeFile,
        ];
      }),
    );

    await writeAuditLog(deps.db, {
      actorId: req.auth!.user.id,
      action: 'drive.export_csv',
      details: { driveId, exportedCount: rowsRes.rows.length },
    });

    const slug = sanitizeOriginalFilename(`${drive.company_name}_${drive.title}`).replace(/\s+/g, '_');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${slug}_students.csv"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).send(csv);
  });

  // Export resumes ZIP for consenting registered students using jszip.
  router.get('/drives/:driveId/export/resumes.zip', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');

    const driveRes = await deps.db.query<{
      title: string;
      company_name: string;
      registration_type: 'in_portal' | 'company_form';
    }>(
      `SELECT d.title, c.name AS company_name, d.registration_type::text AS registration_type
       FROM drives d
       JOIN companies c ON c.id = d.company_id
       WHERE d.id = $1 AND d.deleted_at IS NULL`,
      [driveId],
    );
    const drive = driveRes.rows[0];
    if (!drive) {
      throw new AppError(404, 'Drive not found.');
    }

    const rowsRes = await deps.db.query<{
      register_no: string;
      storage_key: string;
      original_name: string;
    }>(
      `SELECT
         sp.register_no,
         sf.storage_key,
         sf.original_name
       FROM applications a
       JOIN users u ON u.id = a.student_id
       JOIN student_profiles sp ON sp.user_id = u.id
       JOIN stored_files sf ON sf.id = sp.resume_file_id
       LEFT JOIN drive_form_tracking ft ON ft.drive_id = a.drive_id AND ft.student_id = a.student_id
       WHERE a.drive_id = $1
         AND a.status <> 'withdrawn'
         AND u.deleted_at IS NULL
         AND (
           ($2::text = 'in_portal' AND a.share_consent = TRUE)
           OR ($2::text = 'company_form' AND ft.form_status IN ('submitted', 'confirmed') AND ft.share_consent = TRUE)
         )
       ORDER BY sp.register_no ASC`,
      [driveId, drive.registration_type],
    );

    const zip = new JSZip();
    const usedNames = new Set<string>();
    let includedCount = 0;

    for (const row of rowsRes.rows) {
      if (!(await deps.storage.exists(row.storage_key))) {
        continue;
      }
      const stream = await deps.storage.getStream(row.storage_key);
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      let entryName = `${sanitizeOriginalFilename(row.register_no)}_${sanitizeOriginalFilename(row.original_name || 'resume.pdf')}`;
      if (usedNames.has(entryName)) {
        entryName = `${includedCount + 1}_${entryName}`;
      }
      usedNames.add(entryName);
      zip.file(entryName, Buffer.concat(chunks));
      includedCount += 1;
    }

    const zipBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });

    await writeAuditLog(deps.db, {
      actorId: req.auth!.user.id,
      action: 'drive.export_resumes_zip',
      details: { driveId, includedCount },
    });

    const slug = sanitizeOriginalFilename(`${drive.company_name}_${drive.title}`).replace(/\s+/g, '_');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Length', String(zipBuffer.length));
    res.setHeader('Content-Disposition', `attachment; filename="${slug}_resumes.zip"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).send(zipBuffer);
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
      cgpa: string | null;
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
          cgpa: r.cgpa !== null ? Number(r.cgpa) : null,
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
      await assertFileIsClean({
        scanner,
        buffer: csvBuffer,
        label: 'student CSV',
        db: deps.db,
        actorId: req.auth!.user.id,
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
      await assertFileIsClean({
        scanner,
        buffer: csvBuffer,
        label: 'student CSV',
        db: deps.db,
        actorId: req.auth!.user.id,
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

  // --- Deleted placement records list & restore (Officer & Super Admin) ---
  router.get('/deleted', async (_req, res) => {
    const [companiesRes, drivesRes, roundsRes, resultsRes, prepRes] = await Promise.all([
      deps.db.query<{ id: string; name: string; website: string | null; deleted_at: string }>(
        `SELECT id::text AS id, name, website, deleted_at::text AS deleted_at
         FROM companies
         WHERE deleted_at IS NOT NULL
         ORDER BY deleted_at DESC, id DESC`,
      ),
      deps.db.query<{
        id: string;
        title: string;
        company_name: string;
        status: string;
        drive_date: string;
        company_deleted: boolean;
        deleted_at: string;
      }>(
        `SELECT d.id::text AS id, d.title, c.name AS company_name, d.status::text AS status,
                d.drive_date::text AS drive_date,
                (c.deleted_at IS NOT NULL) AS company_deleted,
                d.deleted_at::text AS deleted_at
         FROM drives d
         JOIN companies c ON c.id = d.company_id
         WHERE d.deleted_at IS NOT NULL
         ORDER BY d.deleted_at DESC, d.id DESC`,
      ),
      deps.db.query<{
        id: string;
        drive_id: string;
        drive_title: string;
        company_name: string;
        round_no: number;
        name: string;
        is_final: boolean;
        drive_deleted: boolean;
        deleted_at: string;
      }>(
        `SELECT dr.id::text AS id, dr.drive_id::text AS drive_id,
                d.title AS drive_title, c.name AS company_name,
                dr.round_no, dr.name, dr.is_final,
                (d.deleted_at IS NOT NULL) AS drive_deleted,
                dr.deleted_at::text AS deleted_at
         FROM drive_rounds dr
         JOIN drives d ON d.id = dr.drive_id
         JOIN companies c ON c.id = d.company_id
         WHERE dr.deleted_at IS NOT NULL
         ORDER BY dr.deleted_at DESC, dr.id DESC`,
      ),
      deps.db.query<{
        drive_id: string;
        round_id: string;
        application_id: string;
        drive_title: string;
        company_name: string;
        round_no: number;
        round_name: string;
        register_no: string;
        student_name: string;
        outcome: string;
        deleted_at: string;
      }>(
        `SELECT rr.drive_id::text AS drive_id, rr.round_id::text AS round_id,
                rr.application_id::text AS application_id,
                d.title AS drive_title, c.name AS company_name,
                dr.round_no, dr.name AS round_name,
                sp.register_no, u.name AS student_name,
                rr.outcome::text AS outcome, rr.deleted_at::text AS deleted_at
         FROM round_results rr
         JOIN drives d ON d.id = rr.drive_id
         JOIN companies c ON c.id = d.company_id
         JOIN drive_rounds dr ON dr.id = rr.round_id
         JOIN applications a ON a.id = rr.application_id
         JOIN users u ON u.id = a.student_id
         JOIN student_profiles sp ON sp.user_id = u.id
         WHERE rr.deleted_at IS NOT NULL
         ORDER BY rr.deleted_at DESC`,
      ),
      deps.db.query<{
        id: string;
        title: string;
        category: string;
        deleted_at: string;
      }>(
        `SELECT id::text AS id, title, category::text AS category, deleted_at::text AS deleted_at
         FROM prep_materials
         WHERE deleted_at IS NOT NULL
         ORDER BY deleted_at DESC, id DESC`,
      ),
    ]);

    res.status(200).json({
      companies: companiesRes.rows.map((r) => ({
        id: r.id,
        name: r.name,
        website: r.website,
        deletedAt: r.deleted_at,
      })),
      drives: drivesRes.rows.map((r) => ({
        id: r.id,
        title: r.title,
        companyName: r.company_name,
        status: r.status,
        driveDate: r.drive_date,
        companyDeleted: r.company_deleted,
        deletedAt: r.deleted_at,
      })),
      rounds: roundsRes.rows.map((r) => ({
        id: r.id,
        driveId: r.drive_id,
        driveTitle: r.drive_title,
        companyName: r.company_name,
        roundNo: r.round_no,
        name: r.name,
        isFinal: r.is_final,
        driveDeleted: r.drive_deleted,
        deletedAt: r.deleted_at,
      })),
      results: resultsRes.rows.map((r) => ({
        driveId: r.drive_id,
        roundId: r.round_id,
        applicationId: r.application_id,
        driveTitle: r.drive_title,
        companyName: r.company_name,
        roundNo: r.round_no,
        roundName: r.round_name,
        registerNo: r.register_no,
        studentName: r.student_name,
        outcome: r.outcome,
        deletedAt: r.deleted_at,
      })),
      prepMaterials: prepRes.rows.map((r) => ({
        id: r.id,
        title: r.title,
        category: r.category,
        deletedAt: r.deleted_at,
      })),
    });
  });

  router.post('/companies/:id/restore', async (req, res) => {
    const companyId = parseBigIntIdString(req.params.id, 'company ID');
    const company = await restoreCompany(deps.db, { companyId, actorId: req.auth!.user.id });
    res.status(200).json({ company, message: 'Company restored.' });
  });

  router.post('/drives/:id/restore', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.id, 'drive ID');
    const drive = await restoreDrive(deps.db, { driveId, actorId: req.auth!.user.id });
    res.status(200).json({ drive, message: 'Drive restored. No old alerts were sent.' });
  });

  router.post('/drives/:driveId/rounds/:roundId/restore', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
    const roundId = parseBigIntIdString(req.params.roundId, 'round ID');
    const round = await restoreRound(deps.db, { driveId, roundId, actorId: req.auth!.user.id });
    res.status(200).json({
      round,
      message: 'Round restored and statuses recalculated without sending old alerts.',
    });
  });

  router.post('/drives/:driveId/rounds/:roundId/results/:applicationId/restore', async (req, res) => {
    const driveId = parseBigIntIdString(req.params.driveId, 'drive ID');
    const roundId = parseBigIntIdString(req.params.roundId, 'round ID');
    const applicationId = parseBigIntIdString(req.params.applicationId, 'application ID');
    const result = await restoreRoundResult(deps.db, {
      driveId,
      roundId,
      applicationId,
      actorId: req.auth!.user.id,
    });
    res.status(200).json({
      result,
      message: 'Result restored and status recalculated without sending old alerts.',
    });
  });

  router.post('/prep/:id/restore', async (req, res) => {
    const materialId = parseBigIntIdString(req.params.id, 'material ID');
    const material = await restorePrepMaterial(deps.db, {
      materialId,
      actorId: req.auth!.user.id,
    });
    res.status(200).json({
      material,
      message:
        material.deletedCourseCount > 0
          ? `Preparation material restored (${material.deletedCourseCount} linked course(s) are still deleted).`
          : 'Preparation material restored.',
    });
  });

  return router;
}
