import { config as loadDotenv } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPgPool } from '../db/pool.js';
import { syncCuratedPrepLinks } from '../db/prepLinks.js';

const here = dirname(fileURLToPath(import.meta.url));
loadDotenv({ path: resolve(here, '../../../.env') });

async function main() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not configured in .env.');
  }

  const db = createPgPool(databaseUrl);
  try {
    const result = await db.withTransaction(async (client) => {
      const uploaderRes = await client.query<{ id: string }>(
        `SELECT id::text AS id
         FROM users
         WHERE deleted_at IS NULL AND role IN ('admin', 'super_admin')
         ORDER BY CASE WHEN role = 'admin' THEN 0 ELSE 1 END, id ASC
         LIMIT 1`,
      );
      const uploader = uploaderRes.rows[0];
      if (!uploader) {
        throw new Error('No active officer or super admin account found to attribute prep links.');
      }

      const deptRes = await client.query<{ id: number; code: string }>(
        'SELECT id, code FROM departments WHERE deleted_at IS NULL',
      );
      const deptIdsByCode = new Map<string, number>();
      for (const row of deptRes.rows) {
        deptIdsByCode.set(row.code, row.id);
      }

      const summary = await syncCuratedPrepLinks(client, uploader.id, deptIdsByCode);
      const counts = await client.query<{ active: string; hidden: string; assignments: string }>(
        `SELECT
           (SELECT count(*)::text FROM prep_materials WHERE deleted_at IS NULL) AS active,
           (SELECT count(*)::text FROM prep_materials WHERE deleted_at IS NOT NULL) AS hidden,
           (SELECT count(*)::text FROM prep_material_departments) AS assignments`,
      );
      return { ...summary, counts: counts.rows[0]! };
    });

    console.log(
      `Course prep links synced. Hidden fake: ${result.hiddenFakeCount}, inserted: ${result.insertedCount}, updated: ${result.updatedCount}. Active total: ${result.counts.active}, hidden total: ${result.counts.hidden}, course assignments: ${result.counts.assignments}.`,
    );
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
