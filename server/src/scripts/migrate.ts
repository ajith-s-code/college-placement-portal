import { getMigrationsDir, loadDbEnv } from '../config/env.js';
import { createPgPool, runMigrations } from '../db/index.js';

async function main() {
  const env = loadDbEnv();
  const db = createPgPool(env.DATABASE_URL);
  try {
    const result = await runMigrations(db, getMigrationsDir());
    console.log(
      `Migrations complete. Applied: ${result.applied.length} (${result.applied.join(', ') || 'none'}), skipped: ${result.skipped.length}.`,
    );
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
