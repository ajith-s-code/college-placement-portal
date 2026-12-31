import type { DbPool } from '../db/types.js';

export const DAILY_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface AuthCleanupResult {
  deletedSessions: number;
  deletedTokens: number;
  deletedRateLimits: number;
}

/**
 * Removes expired sessions/tokens/rate-limit buckets and rows revoked/used more than 24 hours ago.
 */
export async function cleanupExpiredAuthRecords(db: DbPool): Promise<AuthCleanupResult> {
  const [sessionsRes, tokensRes, rateLimitsRes] = await Promise.all([
    db.query(
      `DELETE FROM sessions
       WHERE expires_at < now()
          OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '1 day')`,
    ),
    db.query(
      `DELETE FROM auth_tokens
       WHERE expires_at < now()
          OR (used_at IS NOT NULL AND used_at < now() - interval '1 day')`,
    ),
    db.query('DELETE FROM rate_limit_buckets WHERE reset_at <= now()'),
  ]);

  return {
    deletedSessions: sessionsRes.rowCount ?? 0,
    deletedTokens: tokensRes.rowCount ?? 0,
    deletedRateLimits: rateLimitsRes.rowCount ?? 0,
  };
}

export interface DailyCleanupHandle {
  stop: () => void;
}

export function startDailyAuthCleanup(
  db: DbPool,
  intervalMs: number = DAILY_CLEANUP_INTERVAL_MS,
): DailyCleanupHandle {
  const run = async () => {
    try {
      const result = await cleanupExpiredAuthRecords(db);
      if (result.deletedSessions > 0 || result.deletedTokens > 0 || result.deletedRateLimits > 0) {
        console.log(
          `[auth-cleanup] deletedSessions=${result.deletedSessions} deletedTokens=${result.deletedTokens} deletedRateLimits=${result.deletedRateLimits}`,
        );
      }
    } catch (err) {
      console.error('[auth-cleanup]', err instanceof Error ? err.message : err);
    }
  };

  void run();
  const timer = setInterval(() => void run(), intervalMs);
  timer.unref();

  return {
    stop() {
      clearInterval(timer);
    },
  };
}
