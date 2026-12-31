import { writeAuditLog } from '../auth/audit.js';
import { revokeAllUserSessions } from '../auth/sessions.js';
import { loadDbEnv } from '../config/env.js';
import { createPgPool } from '../db/pool.js';

function readEmailArg(argv: string[]): string | null {
  const idx = argv.indexOf('--email');
  if (idx >= 0 && argv[idx + 1]) {
    return argv[idx + 1]!.trim().toLowerCase();
  }
  return null;
}

const email = readEmailArg(process.argv.slice(2));
if (!email) {
  console.error('Usage: npm --workspace server run mfa:reset -- --email user@example.edu');
  process.exit(1);
}

const env = loadDbEnv();
const db = createPgPool(env.DATABASE_URL);

try {
  const result = await db.withTransaction(async (client) => {
    const userRes = await client.query<{ id: string; role: string; email: string }>(
      `SELECT id::text AS id, role::text AS role, email
       FROM users
       WHERE lower(email) = $1 AND deleted_at IS NULL
       FOR UPDATE`,
      [email],
    );
    const user = userRes.rows[0];
    if (!user) {
      throw new Error('No active account found for that email address.');
    }
    if (user.role !== 'admin' && user.role !== 'super_admin') {
      throw new Error('That account does not use two-step login.');
    }

    await client.query(
      `UPDATE users
       SET mfa_enabled = FALSE,
           mfa_secret_encrypted = NULL,
           mfa_pending_secret_encrypted = NULL,
           mfa_enrolled_at = NULL,
           mfa_last_used_step = NULL,
           mfa_failed_attempts = 0,
           mfa_locked_until = NULL
       WHERE id = $1`,
      [user.id],
    );
    await client.query('DELETE FROM mfa_recovery_codes WHERE user_id = $1', [user.id]);
    const revokedSessions = await revokeAllUserSessions(client, user.id);

    await writeAuditLog(client, {
      actorId: null,
      action: 'auth.mfa_cli_reset',
      details: { targetUserId: user.id, role: user.role, revokedSessions },
    });

    return { email: user.email, revokedSessions };
  });

  console.log(
    `Two-step login reset for ${result.email}. Revoked ${result.revokedSessions} active session(s). They must enroll a new authenticator app on next sign-in.`,
  );
} catch (err) {
  console.error(err instanceof Error ? err.message : 'Failed to reset two-step login.');
  process.exitCode = 1;
} finally {
  await db.close();
}
