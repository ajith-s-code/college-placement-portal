import { loadDbEnv } from '../config/env.js';
import { createPgPool, seedFakeData } from '../db/index.js';

async function main() {
  const env = loadDbEnv();
  if (env.NODE_ENV === 'production') {
    throw new Error('Refusing to run fake seed script when NODE_ENV=production.');
  }
  const db = createPgPool(env.DATABASE_URL);
  try {
    const summary = await seedFakeData(db);
    console.log('Seed complete:', summary);
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error('Seed failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
