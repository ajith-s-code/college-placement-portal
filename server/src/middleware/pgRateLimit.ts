import type { Request, RequestHandler } from 'express';
import { sha256Hex } from '../auth/crypto.js';
import type { DbPool } from '../db/types.js';

export interface PgRateLimitRule {
  prefix: string;
  max: number;
  windowMs: number;
  keyForRequest: (req: Request) => string | null;
  message: string;
}

const HASH_NAMESPACE = 'placement-rl-v1';

export function hashRateLimitKey(prefix: string, rawIdentifier: string): string {
  const normalized = rawIdentifier.trim().toLowerCase();
  return `${prefix}:${sha256Hex(`${HASH_NAMESPACE}:${prefix}:${normalized}`)}`;
}

export function normalizeClientIp(req: Request): string {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  return ip.trim().toLowerCase();
}

export function extractNormalizedEmail(req: Request): string | null {
  const body = req.body as { email?: unknown } | undefined;
  if (typeof body?.email !== 'string') {
    return null;
  }
  const trimmed = body.email.trim().toLowerCase();
  return trimmed.length > 0 && trimmed.length <= 254 ? trimmed : null;
}

/**
 * Atomically increments a PostgreSQL rate-limit bucket and returns updated hit count & reset timestamp.
 * Stores only hashed identifiers, never raw IPs, emails, or user IDs.
 */
async function incrementPgBucket(
  db: DbPool,
  bucketKey: string,
  windowMs: number,
): Promise<{ hits: number; resetAt: Date }> {
  const windowSeconds = Math.max(1, windowMs / 1000);
  const res = await db.query<{ hits: number; reset_at: string }>(
    `INSERT INTO rate_limit_buckets (bucket_key, hits, reset_at)
     VALUES ($1, 1, now() + make_interval(secs => $2::double precision))
     ON CONFLICT (bucket_key) DO UPDATE
     SET
       hits = CASE
         WHEN rate_limit_buckets.reset_at <= now() THEN 1
         ELSE rate_limit_buckets.hits + 1
       END,
       reset_at = CASE
         WHEN rate_limit_buckets.reset_at <= now() THEN now() + make_interval(secs => $2::double precision)
         ELSE rate_limit_buckets.reset_at
       END
     RETURNING hits, reset_at::text AS reset_at`,
    [bucketKey, windowSeconds],
  );
  const row = res.rows[0]!;
  return {
    hits: Number(row.hits),
    resetAt: new Date(row.reset_at),
  };
}

/**
 * Creates a fail-closed Express middleware enforcing one or more PostgreSQL-backed rate-limit rules.
 * If PostgreSQL fails for any reason, the request is BLOCKED with HTTP 503 instead of passing through.
 */
export function createPgRateLimiter(
  db: DbPool,
  rules: ReadonlyArray<PgRateLimitRule>,
): RequestHandler {
  return async (req, res, next) => {
    for (const rule of rules) {
      const rawId = rule.keyForRequest(req);
      if (!rawId) {
        continue;
      }

      const bucketKey = hashRateLimitKey(rule.prefix, rawId);
      let state: { hits: number; resetAt: Date };
      try {
        state = await incrementPgBucket(db, bucketKey, rule.windowMs);
      } catch (err) {
        console.error(
          '[rate-limit-store-error]',
          err instanceof Error ? err.message : 'database error',
        );
        res.status(503).json({
          error: 'Security checks are temporarily unavailable. Please try again in a moment.',
          code: 'rate_limit_unavailable',
        });
        return;
      }

      const remaining = Math.max(0, rule.max - state.hits);
      const retryAfterSec = Math.max(
        1,
        Math.ceil((state.resetAt.getTime() - Date.now()) / 1000),
      );
      res.setHeader('RateLimit-Limit', String(rule.max));
      res.setHeader('RateLimit-Remaining', String(remaining));
      res.setHeader('RateLimit-Reset', String(retryAfterSec));

      if (state.hits > rule.max) {
        res.setHeader('Retry-After', String(retryAfterSec));
        res.status(429).json({
          error: rule.message,
          code: 'rate_limit_exceeded',
        });
        return;
      }
    }

    next();
  };
}
