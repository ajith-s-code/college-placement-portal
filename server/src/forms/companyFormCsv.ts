import { parse } from 'csv-parse/sync';
import type { DbClient } from '../db/types.js';
import { AppError } from '../middleware/errorHandler.js';

export type FormTrackingStatus = 'link_opened' | 'submitted' | 'confirmed' | 'rejected';

export interface CompanyFormMatch {
  rowNumber: number;
  registerNo: string;
  studentId: string;
  studentName: string;
  email: string;
  previousFormStatus: FormTrackingStatus | 'not_registered';
  willCreateApplication: boolean;
  shareConsent: boolean;
}

export interface CompanyFormMismatch {
  rowNumber: number;
  registerNo: string;
  reason: string;
}

export interface CompanyFormCsvPreview {
  totalRows: number;
  matchedCount: number;
  mismatchCount: number;
  canConfirm: boolean;
  matches: CompanyFormMatch[];
  mismatches: CompanyFormMismatch[];
}

export async function previewCompanyFormCsv(
  client: DbClient,
  params: {
    driveId: string;
    csvBuffer: Buffer;
    maxRows: number;
  },
): Promise<CompanyFormCsvPreview> {
  const driveRes = await client.query<{
    id: string;
    registration_type: 'in_portal' | 'company_form';
    status: string;
    max_arrears: number | null;
  }>(
    `SELECT id::text AS id, registration_type::text AS registration_type,
            status::text AS status, max_arrears
     FROM drives
     WHERE id = $1 AND deleted_at IS NULL`,
    [params.driveId],
  );
  const drive = driveRes.rows[0];
  if (!drive) {
    throw new AppError(404, 'Drive not found.');
  }
  if (drive.registration_type !== 'company_form') {
    throw new AppError(400, 'Company applicant CSV import is only for company form drives.');
  }
  if (drive.status !== 'published' && drive.status !== 'closed') {
    throw new AppError(400, 'Company applicant list can be imported only for published or closed drives.');
  }

  const rawText = params.csvBuffer.toString('utf8').replace(/^\uFEFF/, '');
  let records: Array<Record<string, unknown>>;
  let headers: string[] = [];
  try {
    records = parse(rawText, {
      columns: (cols: string[]) => {
        headers = cols.map((c) => c.trim().toLowerCase());
        return headers;
      },
      skip_empty_lines: true,
      trim: true,
      relax_column_count: false,
    }) as Array<Record<string, unknown>>;
  } catch {
    throw new AppError(400, 'Could not parse company applicant CSV file.');
  }

  if (!headers.includes('register_no')) {
    throw new AppError(400, 'Missing required CSV column: register_no.');
  }
  if (records.length === 0) {
    throw new AppError(400, 'CSV file contains no rows.');
  }
  if (records.length > params.maxRows) {
    throw new AppError(400, `CSV exceeds maximum of ${params.maxRows} rows.`);
  }

  // Load all active students and compute eligibility regardless of deadline/closed status.
  const studentsRes = await client.query<{
    student_id: string;
    student_name: string;
    email: string;
    register_no: string;
    is_eligible: boolean;
    app_id: string | null;
    app_status: string | null;
    form_status: FormTrackingStatus | null;
    share_consent: boolean | null;
  }>(
    `SELECT
       u.id::text AS student_id,
       u.name AS student_name,
       u.email,
       upper(sp.register_no) AS register_no,
       (
         EXISTS (
           SELECT 1 FROM drive_departments dd
           JOIN departments dep ON dep.id = dd.department_id AND dep.deleted_at IS NULL
           WHERE dd.drive_id = $1 AND dd.department_id = u.department_id
         )
         AND EXISTS (
           SELECT 1 FROM drive_batches db
           WHERE db.drive_id = $1 AND db.batch_year = sp.batch_year
         )
         AND ($2::int IS NULL OR sp.arrears <= $2::int)
       ) AS is_eligible,
       a.id::text AS app_id,
       a.status::text AS app_status,
       ft.form_status::text AS form_status,
       ft.share_consent
     FROM users u
     JOIN student_profiles sp ON sp.user_id = u.id
     LEFT JOIN applications a ON a.drive_id = $1 AND a.student_id = u.id
     LEFT JOIN drive_form_tracking ft ON ft.drive_id = $1 AND ft.student_id = u.id
     WHERE u.role = 'student' AND u.is_active AND u.deleted_at IS NULL`,
    [params.driveId, drive.max_arrears],
  );
  const byReg = new Map(studentsRes.rows.map((s) => [s.register_no, s]));

  const seenRegs = new Set<string>();
  const matches: CompanyFormMatch[] = [];
  const mismatches: CompanyFormMismatch[] = [];

  for (let i = 0; i < records.length; i += 1) {
    const rowNumber = i + 2;
    const regNo = String(records[i]!.register_no ?? '').trim().toUpperCase();

    if (!regNo) {
      mismatches.push({ rowNumber, registerNo: '', reason: 'Missing register_no.' });
      continue;
    }
    if (seenRegs.has(regNo)) {
      mismatches.push({
        rowNumber,
        registerNo: regNo,
        reason: `Duplicate register number "${regNo}" in CSV file.`,
      });
      continue;
    }
    seenRegs.add(regNo);

    const stu = byReg.get(regNo);
    if (!stu) {
      mismatches.push({
        rowNumber,
        registerNo: regNo,
        reason: 'No active student matches this register number.',
      });
      continue;
    }
    if (stu.app_status === 'withdrawn') {
      mismatches.push({
        rowNumber,
        registerNo: regNo,
        reason: 'Student has withdrawn from this drive in the portal.',
      });
      continue;
    }
    if (!stu.is_eligible) {
      mismatches.push({
        rowNumber,
        registerNo: regNo,
        reason: 'Student is not eligible for this drive (course, batch, or arrears).',
      });
      continue;
    }

    matches.push({
      rowNumber,
      registerNo: stu.register_no,
      studentId: stu.student_id,
      studentName: stu.student_name,
      email: stu.email,
      previousFormStatus: stu.form_status ?? 'not_registered',
      willCreateApplication: stu.app_id === null,
      // Do NOT assume consent for students who didn't grant it in the portal.
      shareConsent: Boolean(stu.share_consent),
    });
  }

  return {
    totalRows: records.length,
    matchedCount: matches.length,
    mismatchCount: mismatches.length,
    canConfirm: mismatches.length === 0 && matches.length > 0,
    matches,
    mismatches,
  };
}
