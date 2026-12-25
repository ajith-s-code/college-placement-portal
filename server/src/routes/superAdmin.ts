import { Router } from 'express';
import { z } from 'zod';
import { writeAuditLog } from '../auth/audit.js';
import { generateOpaqueToken, hashPassword } from '../auth/crypto.js';
import { revokeAllUserSessions } from '../auth/sessions.js';
import { issueAuthToken } from '../auth/tokens.js';
import type { DbPool } from '../db/types.js';
import type { Mailer } from '../mail/mailer.js';
import { requirePasswordChanged, requireRole } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { buildPaginated, parsePagination } from '../utils/pagination.js';
import { getPgErrorCode, parseBigIntIdString, parsePositiveIntId } from '../utils/validation.js';

export interface SuperAdminRouterDeps {
  db: DbPool;
  mailer: Mailer;
  appBaseUrl: string;
  authTokenExpiryHours: number;
}

const createDepartmentSchema = z
  .object({
    code: z
      .string()
      .trim()
      .toUpperCase()
      .min(2)
      .max(20)
      .regex(/^[A-Z0-9_-]+$/, 'Department code may contain only letters, numbers, _ and -.'),
    name: z.string().trim().min(2).max(120),
    stream: z.enum(['aided', 'unaided']).default('unaided'),
  })
  .strict();

const updateDepartmentSchema = z
  .object({
    code: z
      .string()
      .trim()
      .toUpperCase()
      .min(2)
      .max(20)
      .regex(/^[A-Z0-9_-]+$/)
      .optional(),
    name: z.string().trim().min(2).max(120).optional(),
    stream: z.enum(['aided', 'unaided']).optional(),
  })
  .strict()
  .refine(
    (val) => val.code !== undefined || val.name !== undefined || val.stream !== undefined,
    { message: 'Provide code, name, or stream to update.' },
  );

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
    isActive: z.boolean().optional(),
    departmentId: z.number().int().positive().optional(),
  })
  .strict()
  .refine(
    (val) => val.name !== undefined || val.isActive !== undefined || val.departmentId !== undefined,
    { message: 'Provide at least one field to update.' },
  );

export function createSuperAdminRouter(deps: SuperAdminRouterDeps): Router {
  const router = Router();
  router.use(requirePasswordChanged, requireRole('super_admin'));

  // Departments
  router.get('/departments', async (req, res) => {
    const pagination = parsePagination(req.query);
    const totalRes = await deps.db.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM departments',
    );
    const itemsRes = await deps.db.query<{
      id: number;
      code: string;
      name: string;
      stream: 'aided' | 'unaided';
      student_count: string;
      has_active_coordinator: boolean;
    }>(
      `SELECT
         d.id,
         d.code,
         d.name,
         d.stream::text AS stream,
         (SELECT count(*)::text FROM users u WHERE u.department_id = d.id AND u.role = 'student' AND u.is_active) AS student_count,
         EXISTS (
           SELECT 1 FROM users u WHERE u.department_id = d.id AND u.role = 'coordinator' AND u.is_active
         ) AS has_active_coordinator
       FROM departments d
       ORDER BY d.stream ASC, d.code ASC
       LIMIT $1 OFFSET $2`,
      [pagination.limit, pagination.offset],
    );

    res.status(200).json(
      buildPaginated(
        itemsRes.rows.map((r) => ({
          id: r.id,
          code: r.code,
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
    try {
      const created = await deps.db.withTransaction(async (client) => {
        const result = await client.query<{
          id: number;
          code: string;
          name: string;
          stream: 'aided' | 'unaided';
        }>(
          'INSERT INTO departments (code, name, stream) VALUES ($1, $2, $3::department_stream) RETURNING id, code, name, stream::text AS stream',
          [input.code, input.name, input.stream],
        );
        const dept = result.rows[0]!;
        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'department.created',
          details: { departmentId: dept.id, code: dept.code, name: dept.name, stream: dept.stream },
        });
        return dept;
      });
      res.status(201).json({ department: created });
    } catch (err) {
      if (getPgErrorCode(err) === '23505') {
        throw new AppError(409, 'A department with that code or name already exists.');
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
          code: string;
          name: string;
          stream: 'aided' | 'unaided';
        }>(
          'SELECT id, code, name, stream::text AS stream FROM departments WHERE id = $1',
          [id],
        );
        if (!existing.rows[0]) {
          throw new AppError(404, 'Department not found.');
        }

        const nextCode = input.code ?? existing.rows[0].code;
        const nextName = input.name ?? existing.rows[0].name;
        const nextStream = input.stream ?? existing.rows[0].stream;

        const result = await client.query<{
          id: number;
          code: string;
          name: string;
          stream: 'aided' | 'unaided';
        }>(
          'UPDATE departments SET code = $2, name = $3, stream = $4::department_stream WHERE id = $1 RETURNING id, code, name, stream::text AS stream',
          [id, nextCode, nextName, nextStream],
        );
        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'department.updated',
          details: { departmentId: id, code: nextCode, name: nextName, stream: nextStream },
        });
        return result.rows[0]!;
      });

      res.status(200).json({ department: updated });
    } catch (err) {
      if (getPgErrorCode(err) === '23505') {
        throw new AppError(409, 'A department with that code or name already exists.');
      }
      throw err;
    }
  });

  // Staff: Officers ('admin') and Coordinators ('coordinator')
  router.get('/staff', async (req, res) => {
    const pagination = parsePagination(req.query);
    const roleFilter = req.query.role === 'admin' || req.query.role === 'coordinator' ? req.query.role : null;
    const deptFilter = req.query.departmentId ? parsePositiveIntId(req.query.departmentId, 'department ID') : null;

    const conditions = ["u.role IN ('admin', 'coordinator')"];
    const values: unknown[] = [];

    if (roleFilter) {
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
      throw new AppError(400, 'A coordinator must be assigned to a department.');
    }
    if (input.role === 'admin' && input.departmentId) {
      throw new AppError(400, 'Placement officers cannot be assigned to a single department.');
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

        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'staff.created',
          details: { targetUserId: user.id, role: user.role, departmentId: user.department_id },
        });

        return { user, rawToken: token.rawToken };
      });

      const activateUrl = `${deps.appBaseUrl.replace(/\/$/, '')}/activate?token=${encodeURIComponent(created.rawToken)}`;
      await deps.mailer.sendMail({
        to: created.user.email,
        subject: 'Activate your Placement Portal account',
        text: [
          `Hello ${created.user.name},`,
          '',
          `An account has been created for you on the College Placement Portal (${created.user.role}).`,
          'Use the single-use link below to set your password and activate your account:',
          activateUrl,
          '',
          `This link expires in ${deps.authTokenExpiryHours} hours.`,
        ].join('\n'),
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
          'Email is already in use, or this department already has an active coordinator.',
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
           WHERE id = $1 AND role IN ('admin', 'coordinator')`,
          [targetId],
        );
        const existing = existingRes.rows[0];
        if (!existing) {
          throw new AppError(404, 'Staff account not found.');
        }

        if (input.departmentId !== undefined && existing.role !== 'coordinator') {
          throw new AppError(400, 'Only coordinators can be assigned to a department.');
        }
        if (input.departmentId !== undefined) {
          const deptCheck = await client.query('SELECT 1 FROM departments WHERE id = $1', [
            input.departmentId,
          ]);
          if (!deptCheck.rows[0]) {
            throw new AppError(404, 'Department not found.');
          }
        }

        const nextName = input.name ?? existing.name;
        const nextActive = input.isActive ?? existing.is_active;
        const nextDept =
          existing.role === 'coordinator' ? (input.departmentId ?? existing.department_id) : null;

        const result = await client.query<{
          id: string;
          name: string;
          email: string;
          role: 'admin' | 'coordinator';
          department_id: number | null;
          is_active: boolean;
        }>(
          `UPDATE users
           SET name = $2, is_active = $3, department_id = $4
           WHERE id = $1
           RETURNING id::text AS id, name, email, role::text AS role, department_id, is_active`,
          [targetId, nextName, nextActive, nextDept],
        );

        let revokedSessions = 0;
        if (!nextActive && existing.is_active) {
          revokedSessions = await revokeAllUserSessions(client, targetId);
        }

        await writeAuditLog(client, {
          actorId: req.auth!.user.id,
          action: 'staff.updated',
          details: {
            targetUserId: targetId,
            role: existing.role,
            isActive: nextActive,
            departmentId: nextDept,
            revokedSessions,
          },
        });

        return result.rows[0]!;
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
        throw new AppError(409, 'This department already has an active coordinator.');
      }
      throw err;
    }
  });

  router.post('/staff/:id/resend-activation', async (req, res) => {
    const targetId = parseBigIntIdString(req.params.id, 'staff ID');

    const issued = await deps.db.withTransaction(async (client) => {
      const userRes = await client.query<{
        id: string;
        name: string;
        email: string;
        is_active: boolean;
        activated_at: string | null;
      }>(
        `SELECT id::text AS id, name, email, is_active, activated_at::text AS activated_at
         FROM users
         WHERE id = $1 AND role IN ('admin', 'coordinator')`,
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

      await writeAuditLog(client, {
        actorId: req.auth!.user.id,
        action: 'staff.activation_resent',
        details: { targetUserId: user.id },
      });

      return { user, rawToken: token.rawToken };
    });

    const activateUrl = `${deps.appBaseUrl.replace(/\/$/, '')}/activate?token=${encodeURIComponent(issued.rawToken)}`;
    await deps.mailer.sendMail({
      to: issued.user.email,
      subject: 'Activate your Placement Portal account',
      text: [
        `Hello ${issued.user.name},`,
        '',
        'Use the single-use link below to activate your account:',
        activateUrl,
        '',
        `This link expires in ${deps.authTokenExpiryHours} hours.`,
      ].join('\n'),
    });

    res.status(200).json({ message: 'Activation link sent.' });
  });

  // Audit logs
  router.get('/audit-logs', async (req, res) => {
    const pagination = parsePagination(req.query);
    const action = typeof req.query.action === 'string' && req.query.action.trim() ? req.query.action.trim() : null;

    const conditions: string[] = [];
    const values: unknown[] = [];
    if (action) {
      values.push(action);
      conditions.push(`a.action = $${values.length}`);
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
      action: string;
      details: Record<string, unknown> | null;
      created_at: string;
    }>(
      `SELECT
         a.id::text AS id,
         a.actor_id::text AS actor_id,
         u.email AS actor_email,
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
        itemsRes.rows.map((r) => ({
          id: r.id,
          actorId: r.actor_id,
          actorEmail: r.actor_email,
          action: r.action,
          details: r.details,
          createdAt: r.created_at,
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  return router;
}
