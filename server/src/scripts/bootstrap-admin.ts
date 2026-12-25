import { loadBootstrapAdminEnv, loadDbEnv } from '../config/env.js';
import { bootstrapSuperAdmin, createPgPool } from '../db/index.js';

async function main() {
  const dbEnv = loadDbEnv();
  const adminEnv = loadBootstrapAdminEnv();
  const db = createPgPool(dbEnv.DATABASE_URL);
  try {
    const result = await bootstrapSuperAdmin(db, {
      name: adminEnv.SUPER_ADMIN_NAME,
      email: adminEnv.SUPER_ADMIN_EMAIL,
      password: adminEnv.SUPER_ADMIN_PASSWORD,
    });
    if (result.created) {
      console.log(`Created Super Admin account: ${result.email} (id=${result.userId}).`);
    } else {
      console.log(`Super Admin already exists: ${result.email} (id=${result.userId}).`);
    }
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error('Super Admin bootstrap failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
