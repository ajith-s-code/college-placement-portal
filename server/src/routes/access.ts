import { Router } from 'express';
import {
  assertCoordinatorDepartment,
  requirePasswordChanged,
  requireRole,
} from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';

/**
 * Role and department-scope guard endpoints used to verify the server-side RBAC matrix.
 * Full resource CRUD routes plug into the same middleware in Phase 3.
 */
export function createAccessRouter(): Router {
  const router = Router();

  router.get('/super-admin', requirePasswordChanged, requireRole('super_admin'), (req, res) => {
    res.status(200).json({ ok: true, role: req.auth!.user.role });
  });

  router.get('/officer', requirePasswordChanged, requireRole('admin'), (req, res) => {
    res.status(200).json({ ok: true, role: req.auth!.user.role });
  });

  router.get(
    '/coordinator/departments/:departmentId',
    requirePasswordChanged,
    requireRole('coordinator'),
    (req, res) => {
      const departmentId = Number(req.params.departmentId);
      if (!Number.isInteger(departmentId) || departmentId <= 0) {
        throw new AppError(400, 'Invalid department ID.');
      }
      assertCoordinatorDepartment(req.auth!.user, departmentId);
      res.status(200).json({ ok: true, role: req.auth!.user.role, departmentId });
    },
  );

  router.get('/student', requirePasswordChanged, requireRole('student'), (req, res) => {
    res.status(200).json({ ok: true, role: req.auth!.user.role });
  });

  return router;
}
