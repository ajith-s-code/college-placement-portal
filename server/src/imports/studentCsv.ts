import { parse } from 'csv-parse/sync';
import { z } from 'zod';
import type { DbClient } from '../db/types.js';
import { AppError } from '../middleware/errorHandler.js';

const REQUIRED_HEADERS = [
  'name',
  'email',
  'register_no',
  'course_name',
  'stream',
  'batch_year',
  'arrears',
] as const;

export interface ParsedStudentRow {
  rowNumber: number;
  name: string;
  email: string;
  registerNo: string;
  courseName: string;
  stream: 'aided' | 'unaided';
  departmentId: number;
  batchYear: number;
  cgpa: number | null;
  arrears: number;
}

export interface CsvRowError {
  rowNumber: number;
  field: string;
  message: string;
}

export interface StudentCsvPreview {
  totalRows: number;
  validCount: number;
  errorCount: number;
  canConfirm: boolean;
  validRows: Omit<ParsedStudentRow, 'departmentId'>[];
  errors: CsvRowError[];
}

export interface ValidatedStudentCsvInternal extends StudentCsvPreview {
  rowsToInsert: ParsedStudentRow[];
}

const rowSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters.').max(120),
  email: z.string().trim().toLowerCase().email('Invalid email address.').max(254),
  register_no: z
    .string()
    .trim()
    .toUpperCase()
    .min(3, 'Register number is too short.')
    .max(40, 'Register number is too long.')
    .regex(/^[A-Z0-9_-]+$/, 'Register number may contain only letters, numbers, _ and -.'),
  course_name: z.string().trim().min(2, 'Course name is required.').max(120),
  stream: z
    .string()
    .trim()
    .toLowerCase()
    .refine((v): v is 'aided' | 'unaided' => v === 'aided' || v === 'unaided', {
      message: 'Stream must be "aided" or "unaided".',
    }),
  batch_year: z.coerce
    .number()
    .int('Batch year must be a whole number.')
    .min(2000, 'Batch year must be between 2000 and 2100.')
    .max(2100, 'Batch year must be between 2000 and 2100.'),
  cgpa: z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((v) => {
      if (v === undefined || v === null) return null;
      const trimmed = String(v).trim();
      if (trimmed === '') return null;
      const num = Number(trimmed);
      return Number.isFinite(num) ? num : Number.NaN;
    })
    .refine((v) => v === null || (Number.isFinite(v) && v >= 0 && v <= 10), {
      message: 'CGPA must be between 0 and 10.',
    }),
  arrears: z.coerce
    .number()
    .int('Arrears must be a whole number.')
    .min(0, 'Arrears cannot be negative.')
    .max(100, 'Arrears value is out of range.'),
});

function hasMaxTwoDecimals(value: number): boolean {
  return Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
}

function normalizeCourseKey(name: string): string {
  return name
    .replace(/\s*\((Aided|Unaided)\)\s*$/i, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export async function validateStudentCsv(
  client: DbClient,
  csvBuffer: Buffer,
  maxRows: number,
): Promise<ValidatedStudentCsvInternal> {
  const rawText = csvBuffer.toString('utf8').replace(/^\uFEFF/, '');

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
    throw new AppError(400, 'Could not parse CSV file. Check commas, quotes, and column counts.');
  }

  const missingHeaders = REQUIRED_HEADERS.filter((h) => !headers.includes(h));
  if (missingHeaders.length > 0) {
    throw new AppError(
      400,
      `Missing required CSV columns: ${missingHeaders.join(', ')}.`,
    );
  }

  if (records.length === 0) {
    throw new AppError(400, 'CSV file contains no student rows.');
  }

  if (records.length > maxRows) {
    throw new AppError(
      400,
      `CSV file contains ${records.length} rows, which exceeds the maximum of ${maxRows} rows per import.`,
    );
  }

  // Load lookup tables once.
  const deptRes = await client.query<{
    id: number;
    name: string;
    stream: 'aided' | 'unaided';
  }>('SELECT id, name, stream::text AS stream FROM departments WHERE deleted_at IS NULL');

  const deptByCourseAndStream = new Map<string, { id: number; name: string; stream: 'aided' | 'unaided' }>();
  for (const d of deptRes.rows) {
    deptByCourseAndStream.set(`${normalizeCourseKey(d.name)}|${d.stream}`, d);
    deptByCourseAndStream.set(`${d.name.trim().toLowerCase()}|${d.stream}`, d);
  }

  const existingUsersRes = await client.query<{ email: string; role: string }>(
    'SELECT lower(email) AS email, role::text AS role FROM users WHERE deleted_at IS NULL',
  );
  const existingRoleByEmail = new Map(existingUsersRes.rows.map((u) => [u.email, u.role]));

  const existingRegsRes = await client.query<{ register_no: string }>(
    `SELECT upper(sp.register_no) AS register_no
     FROM student_profiles sp
     JOIN users u ON u.id = sp.user_id
     WHERE u.deleted_at IS NULL`,
  );
  const existingRegs = new Set(existingRegsRes.rows.map((r) => r.register_no));

  const seenEmails = new Set<string>();
  const seenRegs = new Set<string>();
  const errors: CsvRowError[] = [];
  const rowsToInsert: ParsedStudentRow[] = [];

  for (let i = 0; i < records.length; i += 1) {
    const rowNumber = i + 2; // Row 1 is the header.
    const raw = records[i]!;
    const parsed = rowSchema.safeParse(raw);

    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        errors.push({
          rowNumber,
          field: String(issue.path[0] ?? 'row'),
          message: issue.message,
        });
      }

      // Still record normalized email/register_no and check duplicates/staff collisions
      // so the officer sees every problem in one preview pass.
      const rawEmail = String(raw.email ?? '').trim().toLowerCase();
      if (rawEmail) {
        if (seenEmails.has(rawEmail)) {
          errors.push({
            rowNumber,
            field: 'email',
            message: `Duplicate email "${rawEmail}" within CSV file.`,
          });
        } else {
          seenEmails.add(rawEmail);
        }
        const existingRole = existingRoleByEmail.get(rawEmail);
        if (existingRole !== undefined && existingRole !== 'student') {
          errors.push({
            rowNumber,
            field: 'email',
            message: `Email "${rawEmail}" belongs to an existing staff account and cannot be modified by student import.`,
          });
        }
      }

      const rawReg = String(raw.register_no ?? '').trim().toUpperCase();
      if (rawReg) {
        if (seenRegs.has(rawReg)) {
          errors.push({
            rowNumber,
            field: 'register_no',
            message: `Duplicate register number "${rawReg}" within CSV file.`,
          });
        } else {
          seenRegs.add(rawReg);
        }
      }

      const rawCourse = String(raw.course_name ?? '').trim();
      const rawStream = String(raw.stream ?? '').trim().toLowerCase();
      if (rawCourse && (rawStream === 'aided' || rawStream === 'unaided')) {
        if (!deptByCourseAndStream.has(`${normalizeCourseKey(rawCourse)}|${rawStream}`)) {
          errors.push({
            rowNumber,
            field: 'course_name',
            message: `Unknown course "${rawCourse}" (${rawStream === 'aided' ? 'Aided' : 'Unaided'}).`,
          });
        }
      }
      continue;
    }

    const row = parsed.data;
    const rowErrorsStart = errors.length;

    if (row.cgpa !== null && !hasMaxTwoDecimals(row.cgpa)) {
      errors.push({
        rowNumber,
        field: 'cgpa',
        message: 'CGPA can have at most 2 decimal places.',
      });
    }

    const matchedDept = deptByCourseAndStream.get(`${normalizeCourseKey(row.course_name)}|${row.stream}`);
    if (!matchedDept) {
      errors.push({
        rowNumber,
        field: 'course_name',
        message: `Unknown course "${row.course_name}" (${row.stream === 'aided' ? 'Aided' : 'Unaided'}).`,
      });
    }

    if (seenEmails.has(row.email)) {
      errors.push({
        rowNumber,
        field: 'email',
        message: `Duplicate email "${row.email}" within CSV file.`,
      });
    } else {
      seenEmails.add(row.email);
    }

    if (seenRegs.has(row.register_no)) {
      errors.push({
        rowNumber,
        field: 'register_no',
        message: `Duplicate register number "${row.register_no}" within CSV file.`,
      });
    } else {
      seenRegs.add(row.register_no);
    }

    const existingRole = existingRoleByEmail.get(row.email);
    if (existingRole !== undefined) {
      if (existingRole !== 'student') {
        errors.push({
          rowNumber,
          field: 'email',
          message: `Email "${row.email}" belongs to an existing staff account and cannot be modified by student import.`,
        });
      } else {
        errors.push({
          rowNumber,
          field: 'email',
          message: `Email "${row.email}" is already registered.`,
        });
      }
    }

    if (existingRegs.has(row.register_no)) {
      errors.push({
        rowNumber,
        field: 'register_no',
        message: `Register number "${row.register_no}" already exists.`,
      });
    }

    if (errors.length === rowErrorsStart && matchedDept !== undefined) {
      rowsToInsert.push({
        rowNumber,
        name: row.name,
        email: row.email,
        registerNo: row.register_no,
        courseName: matchedDept.name.replace(/\s*\((Aided|Unaided)\)\s*$/i, '').trim(),
        stream: matchedDept.stream,
        departmentId: matchedDept.id,
        batchYear: row.batch_year,
        cgpa: row.cgpa !== null ? Number(row.cgpa.toFixed(2)) : null,
        arrears: row.arrears,
      });
    }
  }

  return {
    totalRows: records.length,
    validCount: rowsToInsert.length,
    errorCount: errors.length,
    canConfirm: errors.length === 0 && rowsToInsert.length > 0,
    validRows: rowsToInsert.map(({ departmentId: _deptId, ...rest }) => rest),
    errors,
    rowsToInsert,
  };
}
