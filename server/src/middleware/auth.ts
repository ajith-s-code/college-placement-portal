import type { RequestHandler } from 'express';
import { lookupActiveSession, type AuthUser, type UserRole } from '../auth/sessions.js';
import type { DbPool } from '../db/types.js';
import { AppError } from './errorHandler.js';

export function createAttachSession(db: DbPool, sessionCookieName: string): RequestHandler {
  return async (req, _res, next) => {
    const rawToken = req.cookies?.[sessionCookieName];
    if (typeof rawToken !== 'string' || rawToken.length < 20) {
      next();
      return;
    }

    const auth = await lookupActiveSession(db, rawToken);
    if (auth) {
      req.auth = auth;
    }
    next();
  };
}

export const requireAuth: RequestHandler = (req, _res, next) => {
  if (!req.auth) {
    next(new AppError(401, 'Please sign in to continue.', { code: 'auth_required' }));
    return;
  }
  next();
};

export const requirePasswordChanged: RequestHandler = (req, _res, next) => {
  if (!req.auth) {
    next(new AppError(401, 'Please sign in to continue.', { code: 'auth_required' }));
    return;
  }
  if (!req.auth.mfaVerified) {
    next(
      new AppError(403, 'Complete two-step verification before continuing.', {
        code: 'mfa_required',
      }),
    );
    return;
  }
  if (req.auth.user.mustChangePassword) {
    next(
      new AppError(403, 'You must change your password before continuing.', {
        code: 'password_change_required',
      }),
    );
    return;
  }
  next();
};

export function requireRole(...allowedRoles: UserRole[]): RequestHandler {
  const allowed = new Set<UserRole>(allowedRoles);
  return (req, _res, next) => {
    if (!req.auth) {
      next(new AppError(401, 'Please sign in to continue.', { code: 'auth_required' }));
      return;
    }
    if (!req.auth.mfaVerified) {
      next(
        new AppError(403, 'Complete two-step verification before continuing.', {
          code: 'mfa_required',
        }),
      );
      return;
    }
    if (!allowed.has(req.auth.user.role)) {
      next(
        new AppError(403, 'You do not have permission to perform this action.', {
          code: 'forbidden',
        }),
      );
      return;
    }
    next();
  };
}

export function assertCoordinatorDepartment(user: AuthUser, departmentId: number): void {
  if (user.role === 'coordinator' && user.departmentId !== departmentId) {
    throw new AppError(403, 'You can only access data for your own department.', {
      code: 'department_forbidden',
    });
  }
}
