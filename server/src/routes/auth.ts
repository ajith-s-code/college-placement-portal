import { Router } from 'express';
import { z } from 'zod';
import { writeAuditLog } from '../auth/audit.js';
import { hashPassword, sha256Hex, verifyDummyPassword, verifyPassword } from '../auth/crypto.js';
import {
  buildCsrfCookieOptions,
  buildSessionCookieOptions,
  createSession,
  revokeAllUserSessions,
  revokeSession,
  type SessionCookieConfig,
  type UserRole,
} from '../auth/sessions.js';
import { consumeAuthToken, issueAuthToken } from '../auth/tokens.js';
import type { TurnstileVerifier } from '../auth/turnstile.js';
import { enqueueOutboxEmail } from '../notifications/outbox.js';
import type { DbPool } from '../db/types.js';
import { requireAuth } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import type { RateLimiters } from '../middleware/rateLimit.js';

const GENERIC_LOGIN_ERROR = 'Invalid email or password.';
const GENERIC_RESET_REQUEST_MESSAGE =
  'If an eligible account exists for that email, a password reset link has been sent.';
const GENERIC_INVALID_TOKEN_ERROR = 'This link is invalid or has expired.';

const strongPasswordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters long.')
  .max(200, 'Password is too long.');

// No role field allowed: server always reads the role from the users table.
const loginSchema = z
  .object({
    email: z.string().trim().email().max(254),
    password: z.string().min(1).max(200),
    turnstileToken: z.string().max(4096).default(''),
  })
  .strict();

const resetRequestSchema = z
  .object({
    email: z.string().trim().email().max(254),
    turnstileToken: z.string().max(4096).default(''),
  })
  .strict();

const resetConfirmSchema = z
  .object({
    token: z.string().min(20).max(512),
    newPassword: strongPasswordSchema,
  })
  .strict();

const activateSchema = z
  .object({
    token: z.string().min(20).max(512),
    password: strongPasswordSchema,
  })
  .strict();

const confirmEmailChangeSchema = z
  .object({
    token: z.string().min(20).max(512),
  })
  .strict();

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(200),
    newPassword: strongPasswordSchema,
  })
  .strict();

export interface AuthRouterDeps {
  db: DbPool;
  cookieConfig: SessionCookieConfig;
  appBaseUrl: string;
  maxFailedLogins: number;
  lockoutMinutes: number;
  passwordResetExpiryMinutes: number;
  verifyTurnstile: TurnstileVerifier;
  rateLimiters: RateLimiters;
}

export function createAuthRouter(deps: AuthRouterDeps): Router {
  const router = Router();
  const cookieMaxAgeMs = deps.cookieConfig.ttlHours * 3600 * 1000;

  router.post('/login', deps.rateLimiters.login, async (req, res) => {
    const input = loginSchema.parse(req.body);
    const normalizedEmail = input.email.toLowerCase();

    const captcha = await deps.verifyTurnstile(input.turnstileToken, req.ip);
    if (!captcha.success) {
      throw new AppError(400, 'CAPTCHA verification failed. Please try again.', {
        code: 'captcha_failed',
      });
    }

    const userRes = await deps.db.query<{
      id: string;
      name: string;
      email: string;
      password_hash: string;
      role: UserRole;
      department_id: number | null;
      must_change_password: boolean;
      failed_logins: number;
      is_locked: boolean;
      is_active: boolean;
      activated_at: string | null;
    }>(
      `SELECT
         id::text AS id,
         name,
         email,
         password_hash,
         role::text AS role,
         department_id,
         must_change_password,
         failed_logins,
         (locked_until IS NOT NULL AND locked_until > now()) AS is_locked,
         is_active,
         activated_at::text AS activated_at
       FROM users
       WHERE lower(email) = $1 AND deleted_at IS NULL`,
      [normalizedEmail],
    );

    const user = userRes.rows[0];

    if (!user || !user.is_active || !user.activated_at || user.is_locked) {
      await verifyDummyPassword(input.password);
      if (user?.is_locked) {
        await writeAuditLog(deps.db, {
          actorId: user.id,
          action: 'auth.login_blocked_locked',
          details: { email: normalizedEmail },
        });
      }
      throw new AppError(401, GENERIC_LOGIN_ERROR, { code: 'invalid_credentials' });
    }

    const valid = await verifyPassword(user.password_hash, input.password);
    if (!valid) {
      await deps.db.withTransaction(async (client) => {
        const updated = await client.query<{ failed_logins: number; locked: boolean }>(
          `UPDATE users
           SET
             failed_logins = failed_logins + 1,
             locked_until = CASE
               WHEN failed_logins + 1 >= $2
               THEN now() + make_interval(mins => $3::int)
               ELSE locked_until
             END
           WHERE id = $1
           RETURNING
             failed_logins,
             (locked_until IS NOT NULL AND locked_until > now()) AS locked`,
          [user.id, deps.maxFailedLogins, deps.lockoutMinutes],
        );
        const state = updated.rows[0];
        if (state?.locked) {
          await writeAuditLog(client, {
            actorId: user.id,
            action: 'auth.account_locked',
            details: { failedLogins: state.failed_logins, lockoutMinutes: deps.lockoutMinutes },
          });
        }
      });

      throw new AppError(401, GENERIC_LOGIN_ERROR, { code: 'invalid_credentials' });
    }

    const session = await deps.db.withTransaction(async (client) => {
      await client.query(
        'UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1',
        [user.id],
      );
      const created = await createSession(client, {
        userId: user.id,
        ttlHours: deps.cookieConfig.ttlHours,
        userAgent: req.get('user-agent') ?? null,
        ipAddress: req.ip ?? null,
      });
      await writeAuditLog(client, {
        actorId: user.id,
        action: 'auth.login_succeeded',
        details: { role: user.role },
      });
      return created;
    });

    res.cookie(
      deps.cookieConfig.sessionCookieName,
      session.rawSessionToken,
      buildSessionCookieOptions(deps.cookieConfig, cookieMaxAgeMs),
    );
    res.cookie(
      deps.cookieConfig.csrfCookieName,
      session.csrfToken,
      buildCsrfCookieOptions(deps.cookieConfig, cookieMaxAgeMs),
    );

    res.status(200).json({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        departmentId: user.department_id,
        mustChangePassword: user.must_change_password,
      },
      csrfToken: session.csrfToken,
    });
  });

  router.get('/me', requireAuth, (req, res) => {
    const auth = req.auth!;
    res.cookie(
      deps.cookieConfig.csrfCookieName,
      auth.csrfToken,
      buildCsrfCookieOptions(deps.cookieConfig, cookieMaxAgeMs),
    );
    res.status(200).json({
      user: auth.user,
      csrfToken: auth.csrfToken,
    });
  });

  router.post('/logout', requireAuth, async (req, res) => {
    const auth = req.auth!;
    await deps.db.withTransaction(async (client) => {
      await revokeSession(client, auth.sessionIdHash);
      await writeAuditLog(client, {
        actorId: auth.user.id,
        action: 'auth.logout',
      });
    });

    res.clearCookie(
      deps.cookieConfig.sessionCookieName,
      buildSessionCookieOptions(deps.cookieConfig),
    );
    res.clearCookie(
      deps.cookieConfig.csrfCookieName,
      buildCsrfCookieOptions(deps.cookieConfig),
    );
    res.status(200).json({ message: 'Signed out.' });
  });

  router.post('/change-password', requireAuth, async (req, res) => {
    const auth = req.auth!;
    const input = changePasswordSchema.parse(req.body);

    const userRes = await deps.db.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1',
      [auth.user.id],
    );
    const currentHash = userRes.rows[0]?.password_hash;
    if (!currentHash || !(await verifyPassword(currentHash, input.currentPassword))) {
      throw new AppError(400, 'Current password is incorrect.', { code: 'invalid_current_password' });
    }

    const newHash = await hashPassword(input.newPassword);
    await deps.db.withTransaction(async (client) => {
      await client.query(
        `UPDATE users
         SET password_hash = $2, must_change_password = FALSE, failed_logins = 0, locked_until = NULL
         WHERE id = $1`,
        [auth.user.id, newHash],
      );
      // End all other sessions for this user.
      const revoked = await revokeAllUserSessions(client, auth.user.id, auth.sessionIdHash);
      await writeAuditLog(client, {
        actorId: auth.user.id,
        action: 'auth.password_changed',
        details: { revokedOtherSessions: revoked },
      });
    });

    res.status(200).json({ message: 'Password updated.' });
  });

  router.post('/password-reset/request', deps.rateLimiters.resetRequest, async (req, res) => {
    const input = resetRequestSchema.parse(req.body);
    const normalizedEmail = input.email.toLowerCase();

    const captcha = await deps.verifyTurnstile(input.turnstileToken, req.ip);
    if (!captcha.success) {
      throw new AppError(400, 'CAPTCHA verification failed. Please try again.', {
        code: 'captcha_failed',
      });
    }

    const userRes = await deps.db.query<{
      id: string;
      name: string;
      email: string;
      is_active: boolean;
      activated_at: string | null;
    }>(
      `SELECT id::text AS id, name, email, is_active, activated_at::text AS activated_at
       FROM users
       WHERE lower(email) = $1 AND deleted_at IS NULL`,
      [normalizedEmail],
    );

    const user = userRes.rows[0];
    if (user && user.is_active && user.activated_at) {
      await deps.db.withTransaction(async (client) => {
        const token = await issueAuthToken(client, {
          userId: user.id,
          purpose: 'password_reset',
          ttlMinutes: deps.passwordResetExpiryMinutes,
        });
        const resetUrl = `${deps.appBaseUrl.replace(/\/$/, '')}/reset-password?token=${encodeURIComponent(token.rawToken)}`;
        await enqueueOutboxEmail(client, {
          to: user.email,
          subject: 'Reset your Placement Portal password',
          text: [
            `Hello ${user.name},`,
            '',
            'Use the link below to reset your password. This link expires and can be used only once:',
            resetUrl,
            '',
            `It expires in ${deps.passwordResetExpiryMinutes} minutes. If you did not request this, you can ignore this email.`,
          ].join('\n'),
        });
        await writeAuditLog(client, {
          actorId: user.id,
          action: 'auth.password_reset_requested',
        });
      });
    }

    // Identical response whether or not the account exists, is active, or is activated.
    res.status(200).json({ message: GENERIC_RESET_REQUEST_MESSAGE });
  });

  router.post('/password-reset/confirm', deps.rateLimiters.tokenConsume, async (req, res) => {
    const input = resetConfirmSchema.parse(req.body);
    const newHash = await hashPassword(input.newPassword);

    const result = await deps.db.withTransaction(async (client) => {
      const consumed = await consumeAuthToken(client, {
        rawToken: input.token,
        purpose: 'password_reset',
      });
      if (!consumed) {
        return null;
      }

      const activeCheck = await client.query<{ id: string }>(
        'SELECT id::text AS id FROM users WHERE id = $1 AND is_active = TRUE AND activated_at IS NOT NULL',
        [consumed.userId],
      );
      if (!activeCheck.rows[0]) {
        return null;
      }

      await client.query(
        `UPDATE users
         SET password_hash = $2, must_change_password = FALSE, failed_logins = 0, locked_until = NULL
         WHERE id = $1`,
        [consumed.userId, newHash],
      );
      const revokedCount = await revokeAllUserSessions(client, consumed.userId);
      await writeAuditLog(client, {
        actorId: consumed.userId,
        action: 'auth.password_reset_completed',
        details: { revokedSessions: revokedCount },
      });
      return { userId: consumed.userId };
    });

    if (!result) {
      throw new AppError(400, GENERIC_INVALID_TOKEN_ERROR, { code: 'invalid_token' });
    }

    res.clearCookie(
      deps.cookieConfig.sessionCookieName,
      buildSessionCookieOptions(deps.cookieConfig),
    );
    res.clearCookie(
      deps.cookieConfig.csrfCookieName,
      buildCsrfCookieOptions(deps.cookieConfig),
    );
    res.status(200).json({ message: 'Password reset complete. Please sign in.' });
  });

  router.post('/activate', deps.rateLimiters.tokenConsume, async (req, res) => {
    const input = activateSchema.parse(req.body);
    const passwordHash = await hashPassword(input.password);

    const result = await deps.db.withTransaction(async (client) => {
      const consumed = await consumeAuthToken(client, {
        rawToken: input.token,
        purpose: 'account_activation',
      });
      if (!consumed) {
        return null;
      }

      const activeCheck = await client.query<{ id: string }>(
        'SELECT id::text AS id FROM users WHERE id = $1 AND is_active = TRUE',
        [consumed.userId],
      );
      if (!activeCheck.rows[0]) {
        return null;
      }

      await client.query(
        `UPDATE users
         SET password_hash = $2, activated_at = now(), must_change_password = FALSE,
             failed_logins = 0, locked_until = NULL
         WHERE id = $1`,
        [consumed.userId, passwordHash],
      );
      await revokeAllUserSessions(client, consumed.userId);
      await writeAuditLog(client, {
        actorId: consumed.userId,
        action: 'auth.account_activated',
      });
      return { userId: consumed.userId };
    });

    if (!result) {
      throw new AppError(400, GENERIC_INVALID_TOKEN_ERROR, { code: 'invalid_token' });
    }

    res.status(200).json({ message: 'Account activated. You can now sign in.' });
  });

  router.post('/confirm-email-change', deps.rateLimiters.tokenConsume, async (req, res) => {
    const input = confirmEmailChangeSchema.parse(req.body);
    const tokenHash = sha256Hex(input.token);

    const outcome = await deps.db.withTransaction(async (client) => {
      const reqRes = await client.query<{
        id: string;
        user_id: string;
        new_email: string;
      }>(
        `SELECT id::text AS id, user_id::text AS user_id, new_email
         FROM email_change_requests
         WHERE token_hash = $1
           AND confirmed_at IS NULL
           AND expires_at > now()
         FOR UPDATE`,
        [tokenHash],
      );
      const changeReq = reqRes.rows[0];
      if (!changeReq) {
        return { kind: 'invalid' as const };
      }

      const activeUser = await client.query<{ email: string }>(
        'SELECT email FROM users WHERE id = $1 AND is_active = TRUE AND deleted_at IS NULL',
        [changeReq.user_id],
      );
      if (!activeUser.rows[0]) {
        return { kind: 'invalid' as const };
      }

      const conflict = await client.query(
        'SELECT 1 FROM users WHERE lower(email) = lower($1) AND id <> $2',
        [changeReq.new_email, changeReq.user_id],
      );
      if (conflict.rows[0]) {
        return { kind: 'conflict' as const };
      }

      const previousEmail = activeUser.rows[0].email;
      await client.query('UPDATE users SET email = $2 WHERE id = $1', [
        changeReq.user_id,
        changeReq.new_email,
      ]);
      await client.query('UPDATE email_change_requests SET confirmed_at = now() WHERE id = $1', [
        changeReq.id,
      ]);
      await writeAuditLog(client, {
        actorId: changeReq.user_id,
        action: 'auth.email_changed',
        details: { previousEmail, newEmail: changeReq.new_email },
      });
      return { kind: 'ok' as const, newEmail: changeReq.new_email };
    });

    if (outcome.kind === 'invalid') {
      throw new AppError(400, GENERIC_INVALID_TOKEN_ERROR, { code: 'invalid_token' });
    }
    if (outcome.kind === 'conflict') {
      throw new AppError(409, 'That email address is already in use.', { code: 'email_in_use' });
    }

    res.status(200).json({
      message: `Your email has been updated to ${outcome.newEmail}.`,
      email: outcome.newEmail,
    });
  });

  return router;
}
