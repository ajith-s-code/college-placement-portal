import { rateLimit, type RateLimitRequestHandler } from 'express-rate-limit';

export interface RateLimitConfig {
  loginMax?: number;
  loginWindowMs?: number;
  resetMax?: number;
  resetWindowMs?: number;
  tokenMax?: number;
  tokenWindowMs?: number;
  apiMax?: number;
  apiWindowMs?: number;
}

export interface RateLimiters {
  login: RateLimitRequestHandler;
  resetRequest: RateLimitRequestHandler;
  tokenConsume: RateLimitRequestHandler;
  api: RateLimitRequestHandler;
}

function makeLimiter(max: number, windowMs: number, message: string): RateLimitRequestHandler {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: message },
  });
}

export function createRateLimiters(config: RateLimitConfig = {}): RateLimiters {
  return {
    login: makeLimiter(
      config.loginMax ?? 10,
      config.loginWindowMs ?? 15 * 60 * 1000,
      'Too many sign-in attempts. Please wait a few minutes and try again.',
    ),
    resetRequest: makeLimiter(
      config.resetMax ?? 5,
      config.resetWindowMs ?? 15 * 60 * 1000,
      'Too many password reset requests. Please wait a few minutes and try again.',
    ),
    tokenConsume: makeLimiter(
      config.tokenMax ?? 10,
      config.tokenWindowMs ?? 15 * 60 * 1000,
      'Too many attempts. Please wait a few minutes and try again.',
    ),
    api: makeLimiter(
      config.apiMax ?? 200,
      config.apiWindowMs ?? 60 * 1000,
      'Too many requests. Please slow down and try again.',
    ),
  };
}
