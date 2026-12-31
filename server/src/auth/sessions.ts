import type { CookieOptions } from 'express';
import type { DbClient } from '../db/types.js';
import { generateOpaqueToken, sha256Hex } from './crypto.js';

export type UserRole = 'super_admin' | 'admin' | 'coordinator' | 'student';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  departmentId: number | null;
  mustChangePassword: boolean;
  mfaEnabled?: boolean;
}

export interface AuthContext {
  sessionIdHash: string;
  csrfToken: string;
  mfaVerified: boolean;
  user: AuthUser;
}

export interface SessionCookieConfig {
  sessionCookieName: string;
  csrfCookieName: string;
  secure: boolean;
  ttlHours: number;
}

export function buildSessionCookieOptions(
  cfg: SessionCookieConfig,
  maxAgeMs?: number,
): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: cfg.secure,
    path: '/',
    ...(maxAgeMs !== undefined ? { maxAge: maxAgeMs } : {}),
  };
}

export function buildCsrfCookieOptions(
  cfg: SessionCookieConfig,
  maxAgeMs?: number,
): CookieOptions {
  return {
    httpOnly: false,
    sameSite: 'lax',
    secure: cfg.secure,
    path: '/',
    ...(maxAgeMs !== undefined ? { maxAge: maxAgeMs } : {}),
  };
}

export async function createSession(
  client: DbClient,
  params: {
    userId: string;
    ttlHours: number;
    userAgent: string | null;
    ipAddress: string | null;
    mfaVerified?: boolean;
    mfaPendingMinutes?: number;
  },
): Promise<{ rawSessionToken: string; sessionIdHash: string; csrfToken: string; expiresAt: Date }> {
  const rawSessionToken = generateOpaqueToken(32);
  const sessionIdHash = sha256Hex(rawSessionToken);
  const csrfToken = generateOpaqueToken(24);
  const mfaVerified = params.mfaVerified ?? true;
  const pendingMinutes = params.mfaPendingMinutes ?? 10;
  const expiresAt = mfaVerified
    ? new Date(Date.now() + params.ttlHours * 3600 * 1000)
    : new Date(Date.now() + pendingMinutes * 60 * 1000);
  const mfaPendingExpiresAt = mfaVerified ? null : expiresAt.toISOString();

  await client.query(
    `INSERT INTO sessions (
       id, user_id, csrf_token, user_agent, ip_address, expires_at, mfa_verified, mfa_pending_expires_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      sessionIdHash,
      params.userId,
      csrfToken,
      params.userAgent ? params.userAgent.slice(0, 500) : null,
      params.ipAddress ? params.ipAddress.slice(0, 100) : null,
      expiresAt.toISOString(),
      mfaVerified,
      mfaPendingExpiresAt,
    ],
  );

  return { rawSessionToken, sessionIdHash, csrfToken, expiresAt };
}

export async function lookupActiveSession(
  client: DbClient,
  rawSessionToken: string,
): Promise<AuthContext | null> {
  const sessionIdHash = sha256Hex(rawSessionToken);
  const res = await client.query<{
    session_id: string;
    csrf_token: string;
    mfa_verified: boolean;
    user_id: string;
    name: string;
    email: string;
    role: UserRole;
    department_id: number | null;
    must_change_password: boolean;
    mfa_enabled: boolean;
  }>(
    `SELECT
       s.id AS session_id,
       s.csrf_token,
       s.mfa_verified,
       u.id::text AS user_id,
       u.name,
       u.email,
       u.role::text AS role,
       u.department_id,
       u.must_change_password,
       u.mfa_enabled
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.id = $1
       AND s.revoked_at IS NULL
       AND s.expires_at > now()
       AND (s.mfa_verified = TRUE OR (s.mfa_pending_expires_at IS NOT NULL AND s.mfa_pending_expires_at > now()))
       AND u.is_active = TRUE
       AND u.deleted_at IS NULL
       AND u.activated_at IS NOT NULL`,
    [sessionIdHash],
  );

  const row = res.rows[0];
  if (!row) {
    return null;
  }

  return {
    sessionIdHash: row.session_id,
    csrfToken: row.csrf_token,
    mfaVerified: row.mfa_verified,
    user: {
      id: row.user_id,
      name: row.name,
      email: row.email,
      role: row.role,
      departmentId: row.department_id,
      mustChangePassword: row.must_change_password,
      mfaEnabled: row.mfa_enabled,
    },
  };
}

export async function revokeSession(client: DbClient, sessionIdHash: string): Promise<void> {
  await client.query(
    'UPDATE sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL',
    [sessionIdHash],
  );
}

export async function revokeAllUserSessions(
  client: DbClient,
  userId: string,
  exceptSessionIdHash?: string,
): Promise<number> {
  if (exceptSessionIdHash) {
    const res = await client.query(
      `UPDATE sessions
       SET revoked_at = now()
       WHERE user_id = $1 AND revoked_at IS NULL AND id <> $2`,
      [userId, exceptSessionIdHash],
    );
    return res.rowCount ?? 0;
  }

  const res = await client.query(
    'UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
    [userId],
  );
  return res.rowCount ?? 0;
}
