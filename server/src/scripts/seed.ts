import { loadDbEnv, loadDevSeedEnv } from '../config/env.js';
import { createPgPool, seedFakeData } from '../db/index.js';

async function main() {
  const env = loadDbEnv();
  const seedEnv = loadDevSeedEnv();

  const db = createPgPool(env.DATABASE_URL);
  try {
    const summary = await seedFakeData(db, {
      superAdmin: seedEnv.DEV_SUPER_ADMIN_PASSWORD,
      officer: seedEnv.DEV_OFFICER_PASSWORD,
      coordinator: seedEnv.DEV_COORDINATOR_PASSWORD,
      student: seedEnv.DEV_STUDENT_PASSWORD,
    });
    console.log('Seed complete:', summary);
    console.log('Demo accounts (development only; passwords read from .env, never printed):');
    console.log('  Super Admin : superadmin@campus-fake.edu  (DEV_SUPER_ADMIN_PASSWORD)');
    console.log('  Officer     : officer1@campus-fake.edu    (DEV_OFFICER_PASSWORD)');
    console.log('  Coordinator : coord.ucs@campus-fake.edu   (U-CS Unaided, DEV_COORDINATOR_PASSWORD)');
    console.log('  Student     : 2026ucs101@student-fake.edu (U-CS Unaided, DEV_STUDENT_PASSWORD)');
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error('Seed failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
