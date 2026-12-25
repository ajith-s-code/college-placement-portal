import type { RequestHandler } from 'express';
import { safeEqualStrings } from '../auth/crypto.js';
import { AppError } from './errorHandler.js';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Verifies X-CSRF-Token against the server-stored session CSRF token on every
 * state-changing request from an authenticated session.
 */
export const requireCsrf: RequestHandler = (req, _res, next) => {
  if (!STATE_CHANGING_METHODS.has(req.method)) {
    next();
    return;
  }

  // Only enforce session CSRF token when an authenticated session is present.
  // Pre-auth endpoints (login, password reset request, activation) are guarded
  // by Turnstile, single-use tokens, and rate limiting.
  if (!req.auth) {
    next();
    return;
  }

  const headerToken = req.get('x-csrf-token');
  if (!headerToken || !safeEqualStrings(headerToken, req.auth.csrfToken)) {
    next(new AppError(403, 'Invalid or missing CSRF token.', { code: 'csrf_invalid' }));
    return;
  }

  next();
};
