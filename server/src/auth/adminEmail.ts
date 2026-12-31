import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { DbPool } from '../db/types.js';
import { getPgErrorCode } from '../utils/validation.js';
import { writeAuditLog } from './audit.js';
import { revokeAllUserSessions } from './sessions.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('Enter a valid email address.')
  .max(254, 'Email address is too long.');

export interface LocalPgConnection {
  host: string;
  port: string;
  user: string;
  password: string;
  database: string;
}

export function normalizeEmailInput(value: string): string {
  return emailSchema.parse(value);
}

/**
 * Ensures the command only ever runs against a local PostgreSQL database
 * (never production, Vercel, demo mode, or a remote host).
 * Never includes the raw DATABASE_URL or password in error messages.
 */
export function assertLocalDatabaseUrl(
  databaseUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): LocalPgConnection {
  if (env.NODE_ENV === 'production') {
    throw new Error('Refused: admin:change-email cannot run when NODE_ENV=production.');
  }
  if (env.VERCEL === '1' || env.VERCEL === 'true') {
    throw new Error('Refused: admin:change-email cannot run in a Vercel environment.');
  }
  if (env.DEMO_MODE?.trim().toLowerCase() === 'true' || env.DEMO_MODE?.trim() === '1') {
    throw new Error('Refused: admin:change-email cannot run when DEMO_MODE is enabled.');
  }

  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error('Refused: DATABASE_URL is not a valid connection URL.');
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('Refused: DATABASE_URL must use the postgres:// or postgresql:// protocol.');
  }

  const hostLower = parsed.hostname.toLowerCase();
  if (!LOCAL_HOSTS.has(hostLower)) {
    throw new Error(
      `Refused: DATABASE_URL host "${parsed.hostname || '(empty)'}" is not local. Only localhost, 127.0.0.1, or ::1 are allowed.`,
    );
  }

  const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
  if (!database || !/^[A-Za-z0-9_.-]+$/.test(database)) {
    throw new Error('Refused: DATABASE_URL does not specify a valid local database name.');
  }

  return {
    host: hostLower === '[::1]' ? '::1' : hostLower,
    port: parsed.port || '5432',
    user: decodeURIComponent(parsed.username || ''),
    password: decodeURIComponent(parsed.password || ''),
    database,
  };
}

export async function assertServerReportsLocal(db: DbPool): Promise<void> {
  const res = await db.query<{ addr: string | null }>(
    'SELECT host(inet_server_addr()) AS addr',
  );
  const addr = res.rows[0]?.addr ?? null;
  if (addr !== null && !LOCAL_HOSTS.has(addr.toLowerCase())) {
    throw new Error(
      `Refused: connected PostgreSQL server reported a non-local address (${addr}).`,
    );
  }
}

export function findPgDumpExecutable(): string | null {
  const probe = spawnSync('pg_dump', ['--version'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (probe.status === 0) {
    return 'pg_dump';
  }

  if (process.platform === 'win32') {
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    for (const version of ['18', '17', '16', '15', '14']) {
      const candidate = join(programFiles, 'PostgreSQL', version, 'bin', 'pg_dump.exe');
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

export function createDatabaseBackup(
  conn: LocalPgConnection,
  backupsDir: string,
  label = 'before_admin_email_change',
): { fileName: string; filePath: string; sizeBytes: number } {
  const pgDump = findPgDumpExecutable();
  if (!pgDump) {
    throw new Error(
      'pg_dump was not found. Install PostgreSQL command-line tools or add PostgreSQL\\bin to PATH before running this command.',
    );
  }

  mkdirSync(backupsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `${conn.database}_${label}_${stamp}.dump`;
  const filePath = join(backupsDir, fileName);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PGHOST: conn.host,
    PGPORT: conn.port,
    PGDATABASE: conn.database,
  };
  if (conn.user) env.PGUSER = conn.user;
  if (conn.password) env.PGPASSWORD = conn.password;

  const result = spawnSync(pgDump, ['-Fc', '--no-owner', '--no-acl', '-f', filePath], {
    env,
    encoding: 'utf8',
    windowsHide: true,
  });

  if (result.error) {
    throw new Error(`Backup failed before running pg_dump: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = (result.stderr || '').trim().split('\n').slice(0, 3).join(' ');
    throw new Error(`Backup failed (pg_dump exit ${result.status}): ${detail || 'unknown error'}`);
  }

  if (!existsSync(filePath)) {
    throw new Error('Backup failed: dump file was not created.');
  }
  const sizeBytes = statSync(filePath).size;
  if (sizeBytes <= 0) {
    throw new Error('Backup failed: dump file is empty.');
  }

  return { fileName, filePath, sizeBytes };
}

export interface ChangeSuperAdminEmailResult {
  userId: string;
  oldEmail: string;
  newEmail: string;
  revokedSessions: number;
  cancelledTokens: number;
  cancelledEmailRequests: number;
}

/**
 * Validates that oldEmail belongs to a non-deleted Super Admin and newEmail is unused.
 */
export async function preflightSuperAdminEmailChange(
  db: DbPool,
  rawOldEmail: string,
  rawNewEmail: string,
): Promise<{ userId: string; oldEmail: string; newEmail: string }> {
  const oldEmail = normalizeEmailInput(rawOldEmail);
  const newEmail = normalizeEmailInput(rawNewEmail);

  if (oldEmail === newEmail) {
    throw new Error('The new email address must be different from the current email address.');
  }

  const userRes = await db.query<{ id: string; email: string; role: string }>(
    `SELECT id::text AS id, email, role::text AS role
     FROM users
     WHERE lower(email) = $1 AND deleted_at IS NULL`,
    [oldEmail],
  );
  const user = userRes.rows[0];
  if (!user) {
    throw new Error('No active Super Admin account found with that current email address.');
  }
  if (user.role !== 'super_admin') {
    throw new Error('This command only works for an existing Super Admin account.');
  }

  const conflictRes = await db.query<{ exists: number }>(
    `SELECT 1 AS exists
     FROM users
     WHERE lower(email) = $1 AND deleted_at IS NULL
     LIMIT 1`,
    [newEmail],
  );
  if (conflictRes.rows[0]) {
    throw new Error('That new email address is already in use by another account.');
  }

  return { userId: user.id, oldEmail: user.email, newEmail };
}

/**
 * Changes an existing Super Admin's email while keeping password_hash, activated_at,
 * must_change_password, two-step login settings, and recovery codes untouched.
 * Revokes all sessions, cancels old activation/reset/email-change links, and writes an audit entry.
 */
export async function changeSuperAdminEmail(
  db: DbPool,
  opts: {
    oldEmail: string;
    newEmail: string;
    backupFile?: string | null;
  },
): Promise<ChangeSuperAdminEmailResult> {
  const oldEmail = normalizeEmailInput(opts.oldEmail);
  const newEmail = normalizeEmailInput(opts.newEmail);

  if (oldEmail === newEmail) {
    throw new Error('The new email address must be different from the current email address.');
  }

  try {
    return await db.withTransaction(async (client) => {
      const userRes = await client.query<{ id: string; email: string; role: string }>(
        `SELECT id::text AS id, email, role::text AS role
         FROM users
         WHERE lower(email) = $1 AND deleted_at IS NULL
         FOR UPDATE`,
        [oldEmail],
      );
      const user = userRes.rows[0];
      if (!user) {
        throw new Error('No active Super Admin account found with that current email address.');
      }
      if (user.role !== 'super_admin') {
        throw new Error('This command only works for an existing Super Admin account.');
      }

      const conflictRes = await client.query<{ id: string }>(
        `SELECT id::text AS id
         FROM users
         WHERE lower(email) = $1 AND deleted_at IS NULL AND id <> $2
         LIMIT 1`,
        [newEmail, user.id],
      );
      if (conflictRes.rows[0]) {
        throw new Error('That new email address is already in use by another account.');
      }

      // Only update the email column: password_hash, activated_at, must_change_password,
      // mfa_* fields, and mfa_recovery_codes stay completely unchanged.
      await client.query(
        'UPDATE users SET email = $2 WHERE id = $1',
        [user.id, newEmail],
      );

      const revokedSessions = await revokeAllUserSessions(client, user.id);
      const deletedTokensRes = await client.query(
        'DELETE FROM auth_tokens WHERE user_id = $1',
        [user.id],
      );
      const cancelledTokens = deletedTokensRes.rowCount ?? 0;
      const deletedReqsRes = await client.query(
        'DELETE FROM email_change_requests WHERE user_id = $1 AND confirmed_at IS NULL',
        [user.id],
      );
      const cancelledEmailRequests = deletedReqsRes.rowCount ?? 0;

      await writeAuditLog(client, {
        actorId: null,
        action: 'super_admin.email_changed_cli',
        details: {
          targetUserId: user.id,
          role: 'super_admin',
          changes: { email: { from: user.email, to: newEmail } },
          revokedSessions,
          cancelledTokens,
          cancelledEmailRequests,
          ...(opts.backupFile ? { backupFile: opts.backupFile } : {}),
        },
      });

      return {
        userId: user.id,
        oldEmail: user.email,
        newEmail,
        revokedSessions,
        cancelledTokens,
        cancelledEmailRequests,
      };
    });
  } catch (err) {
    if (getPgErrorCode(err) === '23505') {
      throw new Error('That new email address is already in use by another account.');
    }
    throw err;
  }
}
