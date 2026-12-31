import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import {
  assertLocalDatabaseUrl,
  assertServerReportsLocal,
  changeSuperAdminEmail,
  createDatabaseBackup,
  normalizeEmailInput,
  preflightSuperAdminEmailChange,
} from '../auth/adminEmail.js';
import { getRepoRoot, loadDbEnv } from '../config/env.js';
import { createPgPool } from '../db/pool.js';

async function main() {
  const env = loadDbEnv();
  const conn = assertLocalDatabaseUrl(env.DATABASE_URL);
  console.log(`Target local database: ${conn.database} (${conn.host}:${conn.port})`);

  const rl = createInterface({ input: stdin, output: stdout });
  let oldEmail: string;
  let newEmail: string;
  try {
    const rawOld = await rl.question('Current Super Admin email: ');
    oldEmail = normalizeEmailInput(rawOld);
    const rawNew = await rl.question('New Super Admin email: ');
    newEmail = normalizeEmailInput(rawNew);
    const rawConfirm = await rl.question('Confirm new email: ');
    const confirmEmail = normalizeEmailInput(rawConfirm);
    if (newEmail !== confirmEmail) {
      throw new Error('The new email addresses do not match. Nothing was changed.');
    }
  } finally {
    rl.close();
  }

  const db = createPgPool(env.DATABASE_URL);
  try {
    await assertServerReportsLocal(db);
    await preflightSuperAdminEmailChange(db, oldEmail, newEmail);

    const backupsDir = join(getRepoRoot(), 'storage', 'backups');
    console.log('Taking database backup before changing email...');
    const backup = createDatabaseBackup(conn, backupsDir, 'before_admin_email_change');
    console.log(`Backup saved: storage/backups/${backup.fileName} (${backup.sizeBytes} bytes)`);

    const result = await changeSuperAdminEmail(db, {
      oldEmail,
      newEmail,
      backupFile: backup.fileName,
    });

    console.log('');
    console.log(`Super Admin email changed: ${result.oldEmail} -> ${result.newEmail}`);
    console.log('Password, two-step login, and recovery codes were kept unchanged.');
    console.log(
      `Ended ${result.revokedSessions} active session(s), cancelled ${result.cancelledTokens} old link(s), and cancelled ${result.cancelledEmailRequests} pending email change request(s).`,
    );
    console.log('Change recorded in the activity log.');
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : 'Failed to change Super Admin email.');
  process.exit(1);
});
