import type { RequestHandler } from 'express';
import { AppError } from './errorHandler.js';

export function blockInDemo(demoMode: boolean, message: string): RequestHandler {
  return (_req, _res, next) => {
    if (demoMode) {
      return next(new AppError(403, message));
    }
    return next();
  };
}

export function blockWhenUploadsDisabled(uploadsEnabled: boolean, message: string): RequestHandler {
  return (_req, _res, next) => {
    if (!uploadsEnabled) {
      return next(new AppError(403, message));
    }
    return next();
  };
}
