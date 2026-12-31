import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { writeAuditLog } from '../auth/audit.js';
import { generateOpaqueToken, hashPassword } from '../auth/crypto.js';
import { revokeAllUserSessions } from '../auth/sessions.js';
import { issueAuthToken } from '../auth/tokens.js';
import type { DbPool } from '../db/types.js';
import { softDeleteCompany, softDeleteDrive, softDeleteRound } from '../drives/deletes.js';
import { restoreDepartment, restoreStaff, restoreStudent } from '../drives/restores.js';
import { requirePasswordChanged, requireRole } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { enqueueOutboxEmail } from '../notifications/outbox.js';
import { buildPaginated, parsePagination } from '../utils/pagination.js';
import { getPgErrorCode, parseBigIntIdString, parsePositiveIntId } from '../utils/validation.js';

export interface SuperAdminRouterDeps {
  db: DbPool;
  appBaseUrl: string;
  authTokenExpiryHours: number;
}

const createDepartmentSchema = z
  .object({
    departmentName: z.string().trim().min(2, 'Department name is required.').max(120).optional(),
    name: z.string().trim().min(2, 'Course name is required.').max(120),
    stream: z.enum(['aided', 'unaided']).default('unaided'),
  })
  .strict();

const updateDepartmentSchema = z
  .object({
    departmentName: z.string().trim().min(2, 'Department name is required.').max(120).optional(),
    name: z.string().trim().min(2, 'Course name is required.').max(120).optional(),
    stream: z.enum(['aided', 'unaided']).optional(),
  })
  .strict()
  .refine(
    (val) =>
      val.departmentName !== undefined || val.name !== undefined || val.stream !== undefined,
    { message: 'Provide department name, course name, or stream to update.' },
  );

function generateDepartmentCodeBase(courseName: string, stream: 'aided' | 'unaided'): string {
  const prefix = stream === 'aided' ? 'A' : 'U';
  const slug = courseName
    .replace(/\((Aided|Unaided)\)/gi, '')
    .replace(/[^A-Za-z0-9]+/g, '')
    .toUpperCase()
    .slice(0, 12);
  return `${prefix}-${slug || 'COURSE'}`;
}

const createStaffSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().toLowerCase().email().max(254),
    role: z.enum(['admin', 'coordinator']),
    departmentId: z.number().int().positive().nullable().optional(),
  })
  .strict();

const updateStaffSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    email: z.string().trim().toLowerCase().email().max(254).optional(),
    isActive: z.boolean().optional(),
    departmentId: z.number().int().positive().optional(),
  })
  .strict()
  .refine(
    (val) =>
      val.name !== undefined ||
      val.email !== undefined ||
      val.isActive !== undefined ||
      val.departmentId !== undefined,
    { message: 'Provide at least one field to update.' },
  );

const createStudentSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().toLowerCase().email().max(254),
    registerNo: z
      .string()
      .trim()
      .toUpperCase()
      .min(3)
      .max(40)
      .regex(/^[A-Z0-9_-]+$/, 'Register number may contain only letters, numbers, _ and -.'),
    departmentId: z.number().int().positive(),
    batchYear: z.number().int().min(2000).max(2100),
    cgpa: z
      .number()
      .min(0)
      .max(10)
      .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, {
        message: 'CGPA can have at most 2 decimal places.',
      })
      .nullable()
      .optional(),
    arrears: z.number().int().min(0).max(100).default(0),
  })
  .strict();

const updateStudentSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    email: z.string().trim().toLowerCase().email().max(254).optional(),
    registerNo: z
      .string()
      .trim()
      .toUpperCase()
      .min(3)
      .max(40)
      .regex(/^[A-Z0-9_-]+$/, 'Register number may contain only letters, numbers, _ and -.')
      .optional(),
    departmentId: z.number().int().positive().optional(),
    batchYear: z.number().int().min(2000).max(2100).optional(),
    cgpa: z
      .number()
      .min(0)
      .max(10)
      .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, {
        message: 'CGPA can have at most 2 decimal places.',
      })
      .nullable()
      .optional(),
    arrears: z.number().int().min(0).max(100).optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: 'Provide at least one field to update.',
  });

export function createSuperAdminRouter(deps: SuperAdminRouterDeps): Router {
  const router = Router();
  router.use(requirePasswordChanged, requireRole('super_admin', 'admin'));

  const isOfficer = (role: string) => role === 'admin';

  async function lockAndCheckLastActiveRole(
    client: { query: DbPool['query'] },
    role: 'super_admin' | 'admin',
    targetIsActive: boolean,
    mode: 'deactivate' | 'delete',
  ): Promise<void> {
    const label = role === 'super_admin' ? 'Super Admin' : 'Placement Officer';
    // Lock all non-deleted rows for this role in deterministic order so concurrent
    // deactivate/delete requests serialize safely and never leave zero active accounts.
    const rowsRes = await client.query<{ id: string; is_active: boolean }>(
      `SELECT id::text AS id, is_active
       FROM users
       WHERE role = $1::user_role AND deleted_at IS NULL
       ORDER BY id ASC
       FOR UPDATE`,
      [role],
    );
    const activeCount = rowsRes.rows.filter((r) => r.is_active).length;
    if (mode === 'deactivate' && targetIsActive && activeCount <= 1) {
      throw new AppError(400, `Cannot deactivate the last active ${label} account.`);
    }
    if (mode === 'delete') {
      if ((targetIsActive && activeCount <= 1) || rowsRes.rows.length <= 1) {
        throw new AppError(400, `Cannot delete the last ${label} account.`);
      }
    }
  }

  function escapeRegExp(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function scrubSuperAdminValue(
    value: unknown,
    saIds: Set<string>,
    saEmails: Set<string>,
    saNames: string[],
  ): unknown {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      const lower = trimmed.toLowerCase();
      if (saIds.has(trimmed) || saEmails.has(lower)) {
        return '[redacted]';
      }
      let out = value;
      for (const email of saEmails) {
        if (email) {
          out = out.replace(new RegExp(escapeRegExp(email), 'gi'), '[redacted]');
        }
      }
      for (const name of saNames) {
        if (name.length >= 2) {
          out = out.replace(new RegExp(escapeRegExp(name), 'gi'), 'System administrator');
        }
      }
      return out;
    }
    if (typeof value === 'number' && saIds.has(String(value))) {
      return '[redacted]';
    }
    if (Array.isArray(value)) {
      return value.map((item) => scrubSuperAdminValue(item, saIds, saEmails, saNames));
    }
    if (typeof value === 'object') {
      const next: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (
          /^(targetUserId|staffId|userId|actorId)$/i.test(k) &&
          (v !== null && v !== undefined && saIds.has(String(v)))
        ) {
          continue;
        }
        next[k] = scrubSuperAdminValue(v, saIds, saEmails, saNames);
      }
      return next;
    }
    return value;
  }

  // Departments
  router.get('/departments', async (req, res) => {
    const pagination = parsePagination(req.query);
    const totalRes = await deps.db.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM departments WHERE deleted_at IS NULL',
    );
    const itemsRes = await deps.db.query<{
      id: number;
      department_name: string;
      name: string;
      stream: 'aided' | 'unaided';
      student_count: string;
      has_active_coordinator: boolean;
    }>(
      `SELECT
         d.id,
         d.department_name,
         d.name,
         d.stream::text AS stream,
         (SELECT count(*)::text FROM users u WHERE u.department_id = d.id AND u.role = 'student' AND u.is_active AND u.deleted_at IS NULL) AS student_count,
         EXISTS (
           SELECT 1 FROM users u WHERE u.department_id = d.id AND u.role = 'coordinator' AND u.is_active AND u.deleted_at IS NULL
         ) AS has_active_coordinator
       FROM departments d
       WHERE d.deleted_at IS NULL
       ORDER BY d.stream ASC, d.department_name ASC, d.name ASC
       LIMIT $1 OFFSET $2`,
      [pagination.limit, pagination.offset],
    );

    res.status(200).json(
      buildPaginated(
        itemsRes.rows.map((r) => ({
          id: r.id,
          departmentName: r.department_name,
          name: r.name,
          stream: r.stream,
          studentCount: Number(r.student_count),
          hasActiveCoordinator: r.has_active_coordinator,
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  router.post('/departments', async (req, res) => {
    const input = createDepartmentSchema.parse(req.body);
    const departmentName = input.departmentName?.trim() || input.name.trim();
    const baseCode = generateDepartmentCodeBase(input.name, input.stream);

    try {
      const created = await deps.db.withTransaction(async (client) => {
        // Generate a unique internal code automatically (never asked from user).
        const existingCodesRes = await client.query<{ code: string }>(
          'SELECT code FROM departments WHERE code = $1 OR code LIKE $2',
          [baseCode, `${baseCode}-%`],
        );
        const existingCodes = new Set(existingCodesRes.rows.map((r) => r.code.toUpperCase()));
        let generatedCode = baseCode;
        let suffix = 2;
        while (existingCodes.has(generatedCode)) {
          const suffixStr = `-${suffix}`;
          generatedCode = `${baseCode.slice(0, 20 - suffixStr.length)}${suffixStr}`;
          suffix += 1;
        }

        const result = await client.query<{
          id: number;
          department_name: string;
          name: string;
          stream: 'aided' | 'unaided';
        }>(
          `INSERT INTO departments (code, department_name, name, stream)
           VALUES ($1, $2, $3, $4::department_stream)
           RETURNING id, department_name, name, stream::text AS stream`,
          [generatedCode, departmentName, input.name, input.stream],
        );
        const row = result.rows[0]!;
        const dept = {
          id: row.id,
          departmentName: row.department_name,
          name: row.name,
          stream: row.stream,
        };
        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'department.created',
          details: {
            departmentId: dept.id,
            departmentName: dept.departmentName,
            name: dept.name,
            stream: dept.stream,
          },
        });
        return dept;
      });
      res.status(201).json({ department: created });
    } catch (err) {
      if (getPgErrorCode(err) === '23505') {
        throw new AppError(409, 'A department with that course name already exists.');
      }
      throw err;
    }
  });

  router.patch('/departments/:id', async (req, res) => {
    const id = parsePositiveIntId(req.params.id, 'department ID');
    const input = updateDepartmentSchema.parse(req.body);

    try {
      const updated = await deps.db.withTransaction(async (client) => {
        const existing = await client.query<{
          id: number;
          department_name: string;
          name: string;
          stream: 'aided' | 'unaided';
        }>(
          'SELECT id, department_name, name, stream::text AS stream FROM departments WHERE id = $1',
          [id],
        );
        if (!existing.rows[0]) {
          throw new AppError(404, 'Department not found.');
        }

        const nextDepartmentName = input.departmentName ?? existing.rows[0].department_name;
        const nextName = input.name ?? existing.rows[0].name;
        const nextStream = input.stream ?? existing.rows[0].stream;

        const result = await client.query<{
          id: number;
          department_name: string;
          name: string;
          stream: 'aided' | 'unaided';
        }>(
          `UPDATE departments
           SET department_name = $2, name = $3, stream = $4::department_stream
           WHERE id = $1
           RETURNING id, department_name, name, stream::text AS stream`,
          [id, nextDepartmentName, nextName, nextStream],
        );
        const row = result.rows[0]!;
        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'department.updated',
          details: {
            departmentId: id,
            departmentName: nextDepartmentName,
            name: nextName,
            stream: nextStream,
          },
        });
        return {
          id: row.id,
          departmentName: row.department_name,
          name: row.name,
          stream: row.stream,
        };
      });

      res.status(200).json({ department: updated });
    } catch (err) {
      if (getPgErrorCode(err) === '23505') {
        throw new AppError(409, 'A course with that name and stream already exists.');
      }
      throw err;
    }
  });

  router.delete('/departments/:id', async (req, res) => {
    const id = parsePositiveIntId(req.params.id, 'department ID');

    await deps.db.withTransaction(async (client) => {
      const deptRes = await client.query<{ id: number; name: string; stream: string }>(
        'SELECT id, name, stream::text AS stream FROM departments WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
        [id],
      );
      const dept = deptRes.rows[0];
      if (!dept) {
        throw new AppError(404, 'Department not found.');
      }

      const activeMembersRes = await client.query<{ students: string; staff: string }>(
        `SELECT
           (SELECT count(*)::text FROM users WHERE department_id = $1 AND role = 'student' AND is_active AND deleted_at IS NULL) AS students,
           (SELECT count(*)::text FROM users WHERE department_id = $1 AND role = 'coordinator' AND is_active AND deleted_at IS NULL) AS staff`,
        [id],
      );
      const activeStudents = Number(activeMembersRes.rows[0]!.students);
      const activeStaff = Number(activeMembersRes.rows[0]!.staff);
      if (activeStudents > 0 || activeStaff > 0) {
        throw new AppError(
          409,
          `Cannot delete this department while it has ${activeStudents} active student(s) and ${activeStaff} active Staff Coordinator(s). Move them to another course first.`,
        );
      }

      await client.query('UPDATE departments SET deleted_at = now() WHERE id = $1', [id]);
      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: 'department.deleted',
        details: { departmentId: id, name: dept.name, stream: dept.stream },
      });
    });

    res.status(200).json({ message: 'Department deleted.' });
  });

  // Staff: Super Admins ('super_admin'), Officers ('admin'), and Staff Coordinators ('coordinator')
  router.get('/staff', async (req, res) => {
    const pagination = parsePagination(req.query);
    const roleFilter =
      req.query.role === 'super_admin' ||
      req.query.role === 'admin' ||
      req.query.role === 'coordinator'
        ? req.query.role
        : null;
    const deptFilter = req.query.departmentId
      ? parsePositiveIntId(req.query.departmentId, 'department ID')
      : null;

    const officerCaller = isOfficer(req.auth!.user.role);
    const conditions = [
      officerCaller
        ? "u.role IN ('admin', 'coordinator')"
        : "u.role IN ('super_admin', 'admin', 'coordinator')",
      'u.deleted_at IS NULL',
    ];
    const values: unknown[] = [];

    if (roleFilter) {
      if (officerCaller && roleFilter === 'super_admin') {
        res.status(200).json(buildPaginated([], 0, pagination));
        return;
      }
      values.push(roleFilter);
      conditions.push(`u.role = $${values.length}::user_role`);
    }
    if (deptFilter !== null) {
      values.push(deptFilter);
      conditions.push(`u.department_id = $${values.length}`);
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    const totalRes = await deps.db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM users u ${whereClause}`,
      values,
    );

    values.push(pagination.limit, pagination.offset);
    const rowsRes = await deps.db.query<{
      id: string;
      name: string;
      email: string;
      role: 'admin' | 'coordinator';
      department_id: number | null;
      department_code: string | null;
      department_name: string | null;
      department_stream: 'aided' | 'unaided' | null;
      is_active: boolean;
      activated_at: string | null;
      mfa_enabled: boolean;
      created_at: string;
    }>(
      `SELECT
         u.id::text AS id,
         u.name,
         u.email,
         u.role::text AS role,
         u.department_id,
         d.code AS department_code,
         d.name AS department_name,
         d.stream::text AS department_stream,
         u.is_active,
         u.activated_at::text AS activated_at,
         u.mfa_enabled,
         u.created_at::text AS created_at
       FROM users u
       LEFT JOIN departments d ON d.id = u.department_id
       ${whereClause}
       ORDER BY u.role ASC, u.name ASC
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );

    res.status(200).json(
      buildPaginated(
        rowsRes.rows.map((r) => ({
          id: r.id,
          name: r.name,
          email: r.email,
          role: r.role,
          departmentId: r.department_id,
          departmentCode: r.department_code,
          departmentName: r.department_name,
          departmentStream: r.department_stream,
          isActive: r.is_active,
          activatedAt: r.activated_at,
          mfaEnabled: r.mfa_enabled,
          createdAt: r.created_at,
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  router.post('/staff', async (req, res) => {
    const input = createStaffSchema.parse(req.body);
    const departmentId = input.role === 'coordinator' ? (input.departmentId ?? null) : null;

    if (input.role === 'coordinator' && departmentId === null) {
      throw new AppError(400, 'A Staff Coordinator must be assigned to a course.');
    }
    if (input.role === 'admin' && input.departmentId) {
      throw new AppError(400, 'Placement officers cannot be assigned to a single course.');
    }

    const unusableHash = await hashPassword(generateOpaqueToken(32));

    try {
      const created = await deps.db.withTransaction(async (client) => {
        if (departmentId !== null) {
          const deptCheck = await client.query('SELECT 1 FROM departments WHERE id = $1', [
            departmentId,
          ]);
          if (!deptCheck.rows[0]) {
            throw new AppError(404, 'Department not found.');
          }
        }

        const userRes = await client.query<{
          id: string;
          name: string;
          email: string;
          role: 'admin' | 'coordinator';
          department_id: number | null;
          is_active: boolean;
        }>(
          `INSERT INTO users (
             name, email, password_hash, role, department_id,
             must_change_password, is_active, activated_at
           )
           VALUES ($1, $2, $3, $4::user_role, $5, TRUE, TRUE, NULL)
           RETURNING id::text AS id, name, email, role::text AS role, department_id, is_active`,
          [input.name, input.email, unusableHash, input.role, departmentId],
        );
        const user = userRes.rows[0]!;

        const token = await issueAuthToken(client, {
          userId: user.id,
          purpose: 'account_activation',
          ttlMinutes: deps.authTokenExpiryHours * 60,
        });

        const activateUrl = `${deps.appBaseUrl.replace(/\/$/, '')}/activate?token=${encodeURIComponent(token.rawToken)}`;
        const roleLabel = user.role === 'coordinator' ? 'Staff Coordinator' : 'Placement Officer';
        await enqueueOutboxEmail(client, {
          to: user.email,
          subject: 'Activate your Placement Portal account',
          text: [
            `Hello ${user.name},`,
            '',
            `An account has been created for you on the College Placement Portal (${roleLabel}).`,
            'Use the single-use link below to set your password and activate your account:',
            activateUrl,
            '',
            `This link expires in ${deps.authTokenExpiryHours} hours.`,
          ].join('\n'),
        });

        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'staff.created',
          details: { targetUserId: user.id, role: user.role, departmentId: user.department_id },
        });

        return { user };
      });

      res.status(201).json({
        staff: {
          id: created.user.id,
          name: created.user.name,
          email: created.user.email,
          role: created.user.role,
          departmentId: created.user.department_id,
          isActive: created.user.is_active,
          activatedAt: null,
        },
      });
    } catch (err) {
      if (getPgErrorCode(err) === '23505') {
        throw new AppError(
          409,
          'Email is already in use, or this course already has an active Staff Coordinator.',
        );
      }
      throw err;
    }
  });

  router.patch('/staff/:id', async (req, res) => {
    const targetId = parseBigIntIdString(req.params.id, 'staff ID');
    const input = updateStaffSchema.parse(req.body);

    try {
      const updated = await deps.db.withTransaction(async (client) => {
        const allowedRolesSql = isOfficer(req.auth!.user.role)
          ? "('admin', 'coordinator')"
          : "('super_admin', 'admin', 'coordinator')";
        const existingRes = await client.query<{
          id: string;
          name: string;
          email: string;
          role: string;
          department_id: number | null;
          is_active: boolean;
        }>(
          `SELECT id::text AS id, name, email, role::text AS role, department_id, is_active
           FROM users
           WHERE id = $1 AND role IN ${allowedRolesSql} AND deleted_at IS NULL
           FOR UPDATE`,
          [targetId],
        );
        const existing = existingRes.rows[0];
        if (!existing) {
          throw new AppError(404, 'Staff account not found.');
        }

        if (existing.id === req.auth!.user.id && input.isActive === false) {
          throw new AppError(400, 'You cannot deactivate your own account.');
        }

        if (
          (existing.role === 'super_admin' || existing.role === 'admin') &&
          existing.is_active &&
          input.isActive === false
        ) {
          await lockAndCheckLastActiveRole(
            client,
            existing.role,
            existing.is_active,
            'deactivate',
          );
        }

        if (input.departmentId !== undefined && existing.role !== 'coordinator') {
          throw new AppError(400, 'Only Staff Coordinators can be assigned to a course.');
        }
        if (input.departmentId !== undefined) {
          const deptCheck = await client.query(
            'SELECT 1 FROM departments WHERE id = $1 AND deleted_at IS NULL',
            [input.departmentId],
          );
          if (!deptCheck.rows[0]) {
            throw new AppError(404, 'Department not found.');
          }
        }

        const nextName = input.name ?? existing.name;
        const nextActive = input.isActive ?? existing.is_active;
        const nextDept =
          existing.role === 'coordinator' ? (input.departmentId ?? existing.department_id) : null;
        const emailChanged =
          input.email !== undefined && input.email.toLowerCase() !== existing.email.toLowerCase();
        const nextEmail = emailChanged ? input.email! : existing.email;

        let resultRow: {
          id: string;
          name: string;
          email: string;
          role: 'super_admin' | 'admin' | 'coordinator';
          department_id: number | null;
          is_active: boolean;
        };
        let revokedSessions = 0;

        if (emailChanged) {
          const unusableHash = await hashPassword(generateOpaqueToken(32));
          const result = await client.query<typeof resultRow>(
            `UPDATE users
             SET name = $2, email = $3, is_active = $4, department_id = $5,
                 password_hash = $6, activated_at = NULL, must_change_password = TRUE,
                 failed_logins = 0, locked_until = NULL
             WHERE id = $1
             RETURNING id::text AS id, name, email, role::text AS role, department_id, is_active`,
            [targetId, nextName, nextEmail, nextActive, nextDept, unusableHash],
          );
          resultRow = result.rows[0]!;
          revokedSessions = await revokeAllUserSessions(client, targetId);
          await client.query('DELETE FROM auth_tokens WHERE user_id = $1', [targetId]);
          await client.query(
            'DELETE FROM email_change_requests WHERE user_id = $1 AND confirmed_at IS NULL',
            [targetId],
          );

          if (nextActive) {
            const token = await issueAuthToken(client, {
              userId: targetId,
              purpose: 'account_activation',
              ttlMinutes: deps.authTokenExpiryHours * 60,
            });
            const activateUrl = `${deps.appBaseUrl.replace(/\/$/, '')}/activate?token=${encodeURIComponent(token.rawToken)}`;
            await enqueueOutboxEmail(client, {
              to: nextEmail,
              subject: 'Activate your updated Placement Portal account',
              text: [
                `Hello ${nextName},`,
                '',
                'Your email address on the College Placement Portal was updated by a Super Admin.',
                'Your previous sessions and links have been cancelled. Use this single-use link to set a new password and activate your account:',
                activateUrl,
                '',
                `This link expires in ${deps.authTokenExpiryHours} hours.`,
              ].join('\n'),
            });
          }
        } else {
          const result = await client.query<typeof resultRow>(
            `UPDATE users
             SET name = $2, is_active = $3, department_id = $4
             WHERE id = $1
             RETURNING id::text AS id, name, email, role::text AS role, department_id, is_active`,
            [targetId, nextName, nextActive, nextDept],
          );
          resultRow = result.rows[0]!;
          if (!nextActive && existing.is_active) {
            revokedSessions = await revokeAllUserSessions(client, targetId);
          }
        }

        const changes: Record<string, unknown> = {};
        if (nextName !== existing.name) changes.name = { from: existing.name, to: nextName };
        if (emailChanged) changes.email = { from: existing.email, to: nextEmail };
        if (nextActive !== existing.is_active) changes.isActive = { from: existing.is_active, to: nextActive };
        if (nextDept !== existing.department_id) changes.departmentId = { from: existing.department_id, to: nextDept };

        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'staff.updated',
          details: {
            targetUserId: targetId,
            role: existing.role,
            changes,
            revokedSessions,
          },
        });

        return resultRow;
      });

      res.status(200).json({
        staff: {
          id: updated.id,
          name: updated.name,
          email: updated.email,
          role: updated.role,
          departmentId: updated.department_id,
          isActive: updated.is_active,
        },
      });
    } catch (err) {
      if (getPgErrorCode(err) === '23505') {
        throw new AppError(
          409,
          'Email is already in use, or this course already has an active Staff Coordinator.',
        );
      }
      throw err;
    }
  });

  // Reset two-step login for a lost authenticator device (cannot reset own account).
  // Officers can reset coordinators and other officers, never Super Admins.
  router.post('/staff/:id/reset-mfa', async (req, res) => {
    const targetId = parseBigIntIdString(req.params.id, 'staff ID');
    if (targetId === req.auth!.user.id) {
      throw new AppError(400, 'You cannot reset your own two-step login from here.');
    }
    const allowedRolesSql = isOfficer(req.auth!.user.role)
      ? "('admin', 'coordinator')"
      : "('super_admin', 'admin', 'coordinator')";

    const revokedSessions = await deps.db.withTransaction(async (client) => {
      const targetRes = await client.query<{ id: string; role: string; email: string }>(
        `SELECT id::text AS id, role::text AS role, email
         FROM users
         WHERE id = $1 AND role IN ${allowedRolesSql} AND deleted_at IS NULL
         FOR UPDATE`,
        [targetId],
      );
      const target = targetRes.rows[0];
      if (!target) {
        throw new AppError(404, 'Staff account not found.');
      }

      await client.query(
        `UPDATE users
         SET mfa_enabled = FALSE,
             mfa_secret_encrypted = NULL,
             mfa_pending_secret_encrypted = NULL,
             mfa_enrolled_at = NULL,
             mfa_last_used_step = NULL,
             mfa_failed_attempts = 0,
             mfa_locked_until = NULL
         WHERE id = $1`,
        [targetId],
      );
      await client.query('DELETE FROM mfa_recovery_codes WHERE user_id = $1', [targetId]);
      const revoked = await revokeAllUserSessions(client, targetId);

      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: 'auth.mfa_reset_by_admin',
        details: { targetUserId: targetId, role: target.role, revokedSessions: revoked },
      });
      return revoked;
    });

    res.status(200).json({
      message: 'Two-step login reset. They must set up an authenticator app on next sign-in.',
      revokedSessions,
    });
  });

  // Soft-delete deactivated staff: removes from staff list and frees their email
  // for reuse while keeping their user ID, past records, and audit log intact.
  router.delete('/staff/:id', async (req, res) => {
    const targetId = parseBigIntIdString(req.params.id, 'staff ID');

    if (targetId === req.auth!.user.id) {
      throw new AppError(400, 'You cannot delete your own account.');
    }

    await deps.db.withTransaction(async (client) => {
      const allowedRolesSql = isOfficer(req.auth!.user.role)
        ? "('admin', 'coordinator')"
        : "('super_admin', 'admin', 'coordinator')";
      const existingRes = await client.query<{
        id: string;
        name: string;
        email: string;
        role: string;
        is_active: boolean;
      }>(
        `SELECT id::text AS id, name, email, role::text AS role, is_active
         FROM users
         WHERE id = $1 AND role IN ${allowedRolesSql} AND deleted_at IS NULL
         FOR UPDATE`,
        [targetId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'Staff account not found.');
      }
      if (existing.role === 'super_admin' || existing.role === 'admin') {
        await lockAndCheckLastActiveRole(
          client,
          existing.role,
          existing.is_active,
          'delete',
        );
      }
      if (existing.is_active) {
        throw new AppError(400, 'Deactivate this staff account before deleting it.');
      }

      const tombstoneEmail = `deleted+${existing.id}+${randomBytes(8).toString('hex')}@deleted.invalid`;
      await client.query(
        `UPDATE users
         SET email = $2, deleted_at = now(), is_active = FALSE
         WHERE id = $1`,
        [existing.id, tombstoneEmail],
      );
      await revokeAllUserSessions(client, existing.id);
      await client.query('DELETE FROM auth_tokens WHERE user_id = $1', [existing.id]);

      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: 'staff.deleted',
        details: {
          targetUserId: existing.id,
          role: existing.role,
          name: existing.name,
          previousEmail: existing.email,
        },
      });
    });

    res.status(200).json({ message: 'Staff account deleted.' });
  });

  router.post('/staff/:id/resend-activation', async (req, res) => {
    const targetId = parseBigIntIdString(req.params.id, 'staff ID');

    await deps.db.withTransaction(async (client) => {
      const userRes = await client.query<{
        id: string;
        name: string;
        email: string;
        is_active: boolean;
        activated_at: string | null;
      }>(
        `SELECT id::text AS id, name, email, is_active, activated_at::text AS activated_at
         FROM users
         WHERE id = $1 AND role IN ('admin', 'coordinator') AND deleted_at IS NULL`,
        [targetId],
      );
      const user = userRes.rows[0];
      if (!user) {
        throw new AppError(404, 'Staff account not found.');
      }
      if (!user.is_active) {
        throw new AppError(400, 'Cannot send activation link to an inactive account.');
      }
      if (user.activated_at) {
        throw new AppError(400, 'This account is already activated.');
      }

      const token = await issueAuthToken(client, {
        userId: user.id,
        purpose: 'account_activation',
        ttlMinutes: deps.authTokenExpiryHours * 60,
      });

      const activateUrl = `${deps.appBaseUrl.replace(/\/$/, '')}/activate?token=${encodeURIComponent(token.rawToken)}`;
      await enqueueOutboxEmail(client, {
        to: user.email,
        subject: 'Activate your Placement Portal account',
        text: [
          `Hello ${user.name},`,
          '',
          'Use the single-use link below to activate your account:',
          activateUrl,
          '',
          `This link expires in ${deps.authTokenExpiryHours} hours.`,
        ].join('\n'),
      });

      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: 'staff.activation_resent',
        details: { targetUserId: user.id },
      });
    });

    res.status(200).json({ message: 'Activation link sent.' });
  });

  // --- Students (Super Admin direct create/view/update/delete) ---
  router.get('/students', async (req, res) => {
    const pagination = parsePagination(req.query);
    const search = typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim() : null;
    const deptFilter = req.query.departmentId
      ? parsePositiveIntId(req.query.departmentId, 'department ID')
      : null;

    const conditions = ["u.role = 'student'", 'u.deleted_at IS NULL'];
    const values: unknown[] = [];
    if (deptFilter !== null) {
      values.push(deptFilter);
      conditions.push(`u.department_id = $${values.length}`);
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
      last_login_at: string | null;
      resume_file_id: string | null;
    }>(
      `SELECT
         u.id::text AS id,
         u.name,
         u.email,
         sp.register_no,
         u.department_id,
         d.name AS department_name,
         d.stream::text AS department_stream,
         sp.batch_year,
         sp.cgpa::text AS cgpa,
         sp.arrears,
         u.is_active,
         u.activated_at::text AS activated_at,
         u.last_login_at::text AS last_login_at,
         sp.resume_file_id::text AS resume_file_id
       FROM users u
       JOIN student_profiles sp ON sp.user_id = u.id
       JOIN departments d ON d.id = u.department_id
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
          lastLoginAt: r.last_login_at,
          resumeFileId: r.resume_file_id,
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  router.post('/students', async (req, res) => {
    const input = createStudentSchema.parse(req.body);
    const unusableHash = await hashPassword(generateOpaqueToken(32));

    try {
      const created = await deps.db.withTransaction(async (client) => {
        const deptCheck = await client.query(
          'SELECT 1 FROM departments WHERE id = $1 AND deleted_at IS NULL',
          [input.departmentId],
        );
        if (!deptCheck.rows[0]) {
          throw new AppError(404, 'Course not found.');
        }

        const userRes = await client.query<{ id: string }>(
          `INSERT INTO users (
             name, email, password_hash, role, department_id,
             must_change_password, is_active, activated_at
           )
           VALUES ($1, $2, $3, 'student', $4, TRUE, TRUE, NULL)
           RETURNING id::text AS id`,
          [input.name, input.email, unusableHash, input.departmentId],
        );
        const userId = userRes.rows[0]!.id;

        const normalizedCgpa =
          input.cgpa !== undefined && input.cgpa !== null
            ? Number(input.cgpa.toFixed(2))
            : null;
        await client.query(
          `INSERT INTO student_profiles (user_id, register_no, batch_year, cgpa, arrears)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            userId,
            input.registerNo,
            input.batchYear,
            normalizedCgpa !== null ? normalizedCgpa.toFixed(2) : null,
            input.arrears,
          ],
        );

        const token = await issueAuthToken(client, {
          userId,
          purpose: 'account_activation',
          ttlMinutes: deps.authTokenExpiryHours * 60,
        });
        const activateUrl = `${deps.appBaseUrl.replace(/\/$/, '')}/activate?token=${encodeURIComponent(token.rawToken)}`;
        await enqueueOutboxEmail(client, {
          to: input.email,
          subject: 'Activate your Placement Portal student account',
          text: [
            `Hello ${input.name},`,
            '',
            'Your student account has been created on the College Placement Portal.',
            'Use the single-use link below to set your password and activate your account:',
            activateUrl,
            '',
            `This link expires in ${deps.authTokenExpiryHours} hours.`,
          ].join('\n'),
        });

        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'student.created',
          details: {
            studentId: userId,
            registerNo: input.registerNo,
            departmentId: input.departmentId,
            batchYear: input.batchYear,
            cgpa: normalizedCgpa,
            arrears: input.arrears,
          },
        });

        return { id: userId, cgpa: normalizedCgpa };
      });

      res.status(201).json({ student: { id: created.id, ...input, cgpa: created.cgpa } });
    } catch (err) {
      if (getPgErrorCode(err) === '23505') {
        throw new AppError(409, 'Email address or register number is already in use.');
      }
      throw err;
    }
  });

  router.patch('/students/:id', async (req, res) => {
    const studentId = parseBigIntIdString(req.params.id, 'student ID');
    const input = updateStudentSchema.parse(req.body);

    try {
      const updated = await deps.db.withTransaction(async (client) => {
        const existingRes = await client.query<{
          id: string;
          name: string;
          email: string;
          department_id: number;
          is_active: boolean;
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
             u.is_active,
             sp.register_no,
             sp.batch_year,
             sp.cgpa::text AS cgpa,
             sp.arrears
           FROM users u
           JOIN student_profiles sp ON sp.user_id = u.id
           WHERE u.id = $1 AND u.role = 'student' AND u.deleted_at IS NULL
           FOR UPDATE`,
          [studentId],
        );
        const existing = existingRes.rows[0];
        if (!existing) {
          throw new AppError(404, 'Student not found.');
        }

        if (input.departmentId !== undefined) {
          const deptCheck = await client.query(
            'SELECT 1 FROM departments WHERE id = $1 AND deleted_at IS NULL',
            [input.departmentId],
          );
          if (!deptCheck.rows[0]) {
            throw new AppError(404, 'Course not found.');
          }
        }

        const nextName = input.name ?? existing.name;
        const emailChanged =
          input.email !== undefined && input.email.toLowerCase() !== existing.email.toLowerCase();
        const nextEmail = emailChanged ? input.email! : existing.email;
        const nextDept = input.departmentId ?? existing.department_id;
        const nextActive = input.isActive ?? existing.is_active;
        const nextReg = input.registerNo ?? existing.register_no;
        const nextBatch = input.batchYear ?? existing.batch_year;
        const prevCgpa = existing.cgpa !== null ? Number(existing.cgpa) : null;
        const nextCgpa =
          input.cgpa !== undefined
            ? input.cgpa !== null
              ? Number(input.cgpa.toFixed(2))
              : null
            : prevCgpa;
        const nextArrears = input.arrears ?? existing.arrears;

        let revokedSessions = 0;
        if (emailChanged) {
          const unusableHash = await hashPassword(generateOpaqueToken(32));
          await client.query(
            `UPDATE users
             SET name = $2, email = $3, department_id = $4, is_active = $5,
                 password_hash = $6, activated_at = NULL, must_change_password = TRUE,
                 failed_logins = 0, locked_until = NULL
             WHERE id = $1`,
            [studentId, nextName, nextEmail, nextDept, nextActive, unusableHash],
          );
          revokedSessions = await revokeAllUserSessions(client, studentId);
          await client.query('DELETE FROM auth_tokens WHERE user_id = $1', [studentId]);
          await client.query(
            'DELETE FROM email_change_requests WHERE user_id = $1 AND confirmed_at IS NULL',
            [studentId],
          );

          if (nextActive) {
            const token = await issueAuthToken(client, {
              userId: studentId,
              purpose: 'account_activation',
              ttlMinutes: deps.authTokenExpiryHours * 60,
            });
            const activateUrl = `${deps.appBaseUrl.replace(/\/$/, '')}/activate?token=${encodeURIComponent(token.rawToken)}`;
            await enqueueOutboxEmail(client, {
              to: nextEmail,
              subject: 'Activate your updated Placement Portal account',
              text: [
                `Hello ${nextName},`,
                '',
                'Your email address on the College Placement Portal was updated by a Super Admin.',
                'Your previous sessions and links have been cancelled. Use this single-use link to set a new password and activate your account:',
                activateUrl,
                '',
                `This link expires in ${deps.authTokenExpiryHours} hours.`,
              ].join('\n'),
            });
          }
        } else {
          await client.query(
            `UPDATE users
             SET name = $2, department_id = $3, is_active = $4
             WHERE id = $1`,
            [studentId, nextName, nextDept, nextActive],
          );
          if (!nextActive && existing.is_active) {
            revokedSessions = await revokeAllUserSessions(client, studentId);
          }
        }

        await client.query(
          `UPDATE student_profiles
           SET register_no = $2, batch_year = $3, cgpa = $4, arrears = $5
           WHERE user_id = $1`,
          [
            studentId,
            nextReg,
            nextBatch,
            nextCgpa !== null ? nextCgpa.toFixed(2) : null,
            nextArrears,
          ],
        );

        const changes: Record<string, { from: unknown; to: unknown }> = {};
        if (nextName !== existing.name) changes.name = { from: existing.name, to: nextName };
        if (emailChanged) changes.email = { from: existing.email, to: nextEmail };
        if (nextReg !== existing.register_no) changes.registerNo = { from: existing.register_no, to: nextReg };
        if (nextDept !== existing.department_id) changes.courseId = { from: existing.department_id, to: nextDept };
        if (nextBatch !== existing.batch_year) changes.batchYear = { from: existing.batch_year, to: nextBatch };
        const cgpaChanged =
          (prevCgpa === null) !== (nextCgpa === null) ||
          (prevCgpa !== null && nextCgpa !== null && Math.abs(nextCgpa - prevCgpa) > 1e-6);
        if (cgpaChanged) changes.cgpa = { from: prevCgpa, to: nextCgpa };
        if (nextArrears !== existing.arrears) changes.arrears = { from: existing.arrears, to: nextArrears };
        if (nextActive !== existing.is_active) changes.isActive = { from: existing.is_active, to: nextActive };

        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'student.updated',
          details: {
            studentId,
            changes,
            revokedSessions,
          },
        });

        return {
          id: studentId,
          name: nextName,
          email: nextEmail,
          registerNo: nextReg,
          departmentId: nextDept,
          batchYear: nextBatch,
          cgpa: nextCgpa,
          arrears: nextArrears,
          isActive: nextActive,
        };
      });

      res.status(200).json({ student: updated });
    } catch (err) {
      if (getPgErrorCode(err) === '23505') {
        throw new AppError(409, 'Email address or register number is already in use.');
      }
      throw err;
    }
  });

  router.delete('/students/:id', async (req, res) => {
    const studentId = parseBigIntIdString(req.params.id, 'student ID');

    await deps.db.withTransaction(async (client) => {
      const existingRes = await client.query<{
        id: string;
        name: string;
        email: string;
        register_no: string;
      }>(
        `SELECT u.id::text AS id, u.name, u.email, sp.register_no
         FROM users u
         JOIN student_profiles sp ON sp.user_id = u.id
         WHERE u.id = $1 AND u.role = 'student' AND u.deleted_at IS NULL
         FOR UPDATE`,
        [studentId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'Student not found.');
      }

      const suffix = randomBytes(8).toString('hex');
      const tombstoneEmail = `deleted+${existing.id}+${suffix}@deleted.invalid`;
      const tombstoneReg = `DELETED-${existing.id}-${suffix}`;

      await client.query(
        'UPDATE users SET email = $2, deleted_at = now(), is_active = FALSE WHERE id = $1',
        [existing.id, tombstoneEmail],
      );
      await client.query(
        'UPDATE student_profiles SET register_no = $2 WHERE user_id = $1',
        [existing.id, tombstoneReg],
      );
      await revokeAllUserSessions(client, existing.id);
      await client.query('DELETE FROM auth_tokens WHERE user_id = $1', [existing.id]);
      await client.query(
        'DELETE FROM email_change_requests WHERE user_id = $1 AND confirmed_at IS NULL',
        [existing.id],
      );

      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: 'student.deleted',
        details: {
          studentId: existing.id,
          name: existing.name,
          previousEmail: existing.email,
          previousRegisterNo: existing.register_no,
        },
      });
    });

    res.status(200).json({ message: 'Student deleted. Their email and register number are now free to reuse.' });
  });

  // --- Placement deletes (delegated to shared helpers used by both Officer and Super Admin) ---
  router.delete('/companies/:id', async (req, res) => {
    const companyId = parseBigIntIdString(req.params.id, 'company ID');
    await softDeleteCompany(deps.db, { companyId, actorId: req.auth!.user.id });
    res.status(200).json({ message: 'Company deleted.' });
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

  // --- Deleted records list & restore (departments, staff, students; Super Admins hidden from Officers) ---
  router.get('/deleted', async (req, res) => {
    const staffRolesSql = isOfficer(req.auth!.user.role)
      ? "('admin', 'coordinator')"
      : "('super_admin', 'admin', 'coordinator')";
    const [departmentsRes, staffRes, studentsRes] = await Promise.all([
      deps.db.query<{
        id: number;
        department_name: string | null;
        name: string;
        stream: 'aided' | 'unaided';
        deleted_at: string;
      }>(
        `SELECT id, department_name, name, stream::text AS stream, deleted_at::text AS deleted_at
         FROM departments
         WHERE deleted_at IS NOT NULL
         ORDER BY deleted_at DESC, id DESC`,
      ),
      deps.db.query<{
        id: string;
        name: string;
        email: string;
        role: string;
        department_name: string | null;
        department_stream: 'aided' | 'unaided' | null;
        deleted_at: string;
      }>(
        `SELECT u.id::text AS id, u.name,
                COALESCE(
                  (
                    SELECT a.details->>'previousEmail'
                    FROM audit_log a
                    WHERE a.action = 'staff.deleted' AND a.details->>'targetUserId' = u.id::text
                    ORDER BY a.id DESC
                    LIMIT 1
                  ),
                  u.email
                ) AS email,
                u.role::text AS role,
                d.name AS department_name, d.stream::text AS department_stream,
                u.deleted_at::text AS deleted_at
         FROM users u
         LEFT JOIN departments d ON d.id = u.department_id
         WHERE u.role IN ${staffRolesSql}
           AND u.deleted_at IS NOT NULL
         ORDER BY u.deleted_at DESC, u.id DESC`,
      ),
      deps.db.query<{
        id: string;
        name: string;
        email: string;
        register_no: string;
        department_name: string | null;
        department_stream: 'aided' | 'unaided' | null;
        batch_year: number;
        deleted_at: string;
      }>(
        `SELECT u.id::text AS id, u.name,
                COALESCE(
                  (
                    SELECT a.details->>'previousEmail'
                    FROM audit_log a
                    WHERE a.action = 'student.deleted' AND a.details->>'studentId' = u.id::text
                    ORDER BY a.id DESC
                    LIMIT 1
                  ),
                  u.email
                ) AS email,
                COALESCE(
                  (
                    SELECT a.details->>'previousRegisterNo'
                    FROM audit_log a
                    WHERE a.action = 'student.deleted' AND a.details->>'studentId' = u.id::text
                    ORDER BY a.id DESC
                    LIMIT 1
                  ),
                  sp.register_no
                ) AS register_no,
                d.name AS department_name, d.stream::text AS department_stream,
                sp.batch_year, u.deleted_at::text AS deleted_at
         FROM users u
         JOIN student_profiles sp ON sp.user_id = u.id
         LEFT JOIN departments d ON d.id = u.department_id
         WHERE u.role = 'student' AND u.deleted_at IS NOT NULL
         ORDER BY u.deleted_at DESC, u.id DESC`,
      ),
    ]);

    res.status(200).json({
      departments: departmentsRes.rows.map((r) => ({
        id: r.id,
        departmentName: r.department_name,
        name: r.name,
        stream: r.stream,
        deletedAt: r.deleted_at,
      })),
      staff: staffRes.rows.map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        role: r.role,
        departmentName: r.department_name,
        departmentStream: r.department_stream,
        deletedAt: r.deleted_at,
      })),
      students: studentsRes.rows.map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        registerNo: r.register_no,
        departmentName: r.department_name,
        departmentStream: r.department_stream,
        batchYear: r.batch_year,
        deletedAt: r.deleted_at,
      })),
    });
  });

  router.post('/departments/:id/restore', async (req, res) => {
    const departmentId = parsePositiveIntId(req.params.id, 'department ID');
    const department = await restoreDepartment(deps.db, {
      departmentId,
      actorId: req.auth!.user.id,
    });
    res.status(200).json({ department, message: 'Course restored.' });
  });

  router.post('/staff/:id/restore', async (req, res) => {
    const staffId = parseBigIntIdString(req.params.id, 'staff ID');
    const staff = await restoreStaff(deps.db, {
      staffId,
      actorId: req.auth!.user.id,
      allowSuperAdmin: !isOfficer(req.auth!.user.role),
    });
    res.status(200).json({
      staff,
      message: 'Staff account restored as deactivated. Reactivate it when ready.',
    });
  });

  router.post('/students/:id/restore', async (req, res) => {
    const studentId = parseBigIntIdString(req.params.id, 'student ID');
    const student = await restoreStudent(deps.db, {
      studentId,
      actorId: req.auth!.user.id,
    });
    res.status(200).json({
      student,
      message: 'Student account restored as deactivated. Reactivate it when ready.',
    });
  });

  // Audit logs (strictly read-only — also enforced append-only by PostgreSQL trigger)
  router.get('/audit-logs', async (req, res) => {
    const pagination = parsePagination(req.query);
    const officerCaller = isOfficer(req.auth!.user.role);
    const action = typeof req.query.action === 'string' && req.query.action.trim() ? req.query.action.trim() : null;

    const conditions: string[] = [];
    const values: unknown[] = [];
    if (action) {
      values.push(action);
      conditions.push(`a.action = $${values.length}`);
    }

    const saIds = new Set<string>();
    const saEmails = new Set<string>();
    const saNames: string[] = [];

    if (officerCaller) {
      const saUsersRes = await deps.db.query<{
        id: string;
        name: string;
        email: string;
        prev_email: string | null;
      }>(
        `SELECT u.id::text AS id, u.name, u.email,
                (
                  SELECT al.details->>'previousEmail'
                  FROM audit_log al
                  WHERE al.action = 'staff.deleted' AND al.details->>'targetUserId' = u.id::text
                  ORDER BY al.id DESC LIMIT 1
                ) AS prev_email
         FROM users u
         WHERE u.role = 'super_admin'`,
      );
      for (const sa of saUsersRes.rows) {
        saIds.add(sa.id);
        if (sa.email && !sa.email.endsWith('@deleted.invalid')) {
          saEmails.add(sa.email.toLowerCase());
        }
        if (sa.prev_email) {
          saEmails.add(sa.prev_email.toLowerCase());
        }
        if (sa.name && sa.name.trim().length >= 2) {
          saNames.push(sa.name.trim());
        }
      }
      if (saIds.size > 0) {
        values.push(Array.from(saIds));
        const idx = values.length;
        // Hide personal Super Admin auth events and staff/MFA actions targeting a Super Admin.
        conditions.push(
          `NOT (a.action LIKE 'auth.%' AND a.actor_id::text = ANY($${idx}::text[]))`,
        );
        conditions.push(
          `NOT (COALESCE(a.details->>'targetUserId', '') = ANY($${idx}::text[]))`,
        );
        conditions.push(
          `NOT (COALESCE(a.details->>'staffId', '') = ANY($${idx}::text[]))`,
        );
        conditions.push(
          `NOT (a.action IN ('staff.created', 'staff.updated', 'staff.deleted', 'staff.restored', 'super_admin.email_changed_cli') AND COALESCE(a.details->>'role', '') = 'super_admin')`,
        );
      }
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const totalRes = await deps.db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM audit_log a ${whereClause}`,
      values,
    );

    values.push(pagination.limit, pagination.offset);
    const itemsRes = await deps.db.query<{
      id: string;
      actor_id: string | null;
      actor_email: string | null;
      actor_role: string | null;
      action: string;
      details: Record<string, unknown> | null;
      created_at: string;
    }>(
      `SELECT
         a.id::text AS id,
         a.actor_id::text AS actor_id,
         u.email AS actor_email,
         u.role::text AS actor_role,
         a.action,
         a.details,
         a.created_at::text AS created_at
       FROM audit_log a
       LEFT JOIN users u ON u.id = a.actor_id
       ${whereClause}
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );

    res.status(200).json(
      buildPaginated(
        itemsRes.rows.map((r) => {
          const hideActor =
            officerCaller && (r.actor_role === 'super_admin' || (r.actor_id !== null && saIds.has(r.actor_id)));
          const sanitizedDetails = officerCaller
            ? (scrubSuperAdminValue(r.details, saIds, saEmails, saNames) as Record<string, unknown> | null)
            : r.details;
          return {
            id: r.id,
            actorId: hideActor ? null : r.actor_id,
            actorEmail: hideActor ? 'System administrator' : r.actor_email,
            action: r.action,
            details: sanitizedDetails,
            createdAt: r.created_at,
          };
        }),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  return router;
}
