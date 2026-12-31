import type { RequestHandler } from 'express';
import { rateLimit, type RateLimitRequestHandler } from 'express-rate-limit';
import type { DbPool } from '../db/types.js';
import {
  createPgRateLimiter,
  extractNormalizedEmail,
  normalizeClientIp,
} from './pgRateLimit.js';

export const DEFAULT_RATE_LIMITS = {
  // Campus Wi-Fi friendly: ~25 courses sharing NAT public IPs.
  loginIpMax: 600,
  loginAccountMax: 10,
  loginWindowMs: 15 * 60 * 1000,

  resetIpMax: 30,
  resetAccountMax: 5,
  resetWindowMs: 15 * 60 * 1000,

  mfaIpMax: 60,
  mfaUserMax: 10,
  mfaWindowMs: 15 * 60 * 1000,

  tokenMax: 600,
  tokenWindowMs: 15 * 60 * 1000,

  apiMax: 3000,
  apiWindowMs: 60 * 1000,
} as const;

export interface RateLimitConfig {
  loginMax?: number;
  loginAccountMax?: number;
  loginWindowMs?: number;
  resetMax?: number;
  resetAccountMax?: number;
  resetWindowMs?: number;
  mfaIpMax?: number;
  mfaUserMax?: number;
  mfaWindowMs?: number;
  tokenMax?: number;
  tokenWindowMs?: number;
  apiMax?: number;
  apiWindowMs?: number;
}

export interface RateLimiters {
  login: RequestHandler;
  resetRequest: RequestHandler;
  mfaVerify: RequestHandler;
  tokenConsume: RateLimitRequestHandler;
  api: RateLimitRequestHandler;
}

function makeMemoryLimiter(max: number, windowMs: number, message: string): RateLimitRequestHandler {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: message },
  });
}

export function createRateLimiters(config: RateLimitConfig = {}, db?: DbPool): RateLimiters {
  const loginWindowMs = config.loginWindowMs ?? DEFAULT_RATE_LIMITS.loginWindowMs;
  const resetWindowMs = config.resetWindowMs ?? DEFAULT_RATE_LIMITS.resetWindowMs;
  const mfaWindowMs = config.mfaWindowMs ?? DEFAULT_RATE_LIMITS.mfaWindowMs;

  const loginMsg = 'Too many sign-in attempts. Please wait a few minutes and try again.';
  const resetMsg = 'Too many password reset requests. Please wait a few minutes and try again.';
  const mfaMsg = 'Too many verification code attempts. Please wait a few minutes and try again.';

  const login: RequestHandler = db
    ? createPgRateLimiter(db, [
        {
          prefix: 'login:ip',
          max: config.loginMax ?? DEFAULT_RATE_LIMITS.loginIpMax,
          windowMs: loginWindowMs,
          keyForRequest: normalizeClientIp,
          message: loginMsg,
        },
        {
          prefix: 'login:acct',
          max: config.loginAccountMax ?? DEFAULT_RATE_LIMITS.loginAccountMax,
          windowMs: loginWindowMs,
          keyForRequest: extractNormalizedEmail,
          message: loginMsg,
        },
      ])
    : makeMemoryLimiter(config.loginMax ?? DEFAULT_RATE_LIMITS.loginIpMax, loginWindowMs, loginMsg);

  const resetRequest: RequestHandler = db
    ? createPgRateLimiter(db, [
        {
          prefix: 'reset:ip',
          max: config.resetMax ?? DEFAULT_RATE_LIMITS.resetIpMax,
          windowMs: resetWindowMs,
          keyForRequest: normalizeClientIp,
          message: resetMsg,
        },
        {
          prefix: 'reset:acct',
          max: config.resetAccountMax ?? DEFAULT_RATE_LIMITS.resetAccountMax,
          windowMs: resetWindowMs,
          keyForRequest: extractNormalizedEmail,
          message: resetMsg,
        },
      ])
    : makeMemoryLimiter(config.resetMax ?? DEFAULT_RATE_LIMITS.resetIpMax, resetWindowMs, resetMsg);

  const mfaVerify: RequestHandler = db
    ? createPgRateLimiter(db, [
        {
          prefix: 'mfa:ip',
          max: config.mfaIpMax ?? DEFAULT_RATE_LIMITS.mfaIpMax,
          windowMs: mfaWindowMs,
          keyForRequest: normalizeClientIp,
          message: mfaMsg,
        },
        {
          prefix: 'mfa:user',
          max: config.mfaUserMax ?? DEFAULT_RATE_LIMITS.mfaUserMax,
          windowMs: mfaWindowMs,
          keyForRequest: (req) => req.auth?.user.id ?? null,
          message: mfaMsg,
        },
      ])
    : makeMemoryLimiter(config.mfaIpMax ?? DEFAULT_RATE_LIMITS.mfaIpMax, mfaWindowMs, mfaMsg);

  return {
    login,
    resetRequest,
    mfaVerify,
    tokenConsume: makeMemoryLimiter(
      config.tokenMax ?? DEFAULT_RATE_LIMITS.tokenMax,
      config.tokenWindowMs ?? DEFAULT_RATE_LIMITS.tokenWindowMs,
      'Too many attempts. Please wait a few minutes and try again.',
    ),
    api: makeMemoryLimiter(
      config.apiMax ?? DEFAULT_RATE_LIMITS.apiMax,
      config.apiWindowMs ?? DEFAULT_RATE_LIMITS.apiWindowMs,
      'Too many requests. Please slow down and try again.',
    ),
  };
}
