import { PGlite } from '@electric-sql/pglite';
import { getMigrationsDir } from '../../src/config/env.js';
import {
  createPgPool,
  runMigrations,
  type DbClient,
  type DbPool,
  type QueryResult,
  type QueryResultRow,
} from '../../src/db/index.js';

function assertSafeTestDatabaseUrl(connectionString: string): void {
  const parsed = new URL(connectionString);
  const dbName = parsed.pathname.replace(/^\//, '');
  if (!dbName || !/test/i.test(dbName)) {
    throw new Error(
      `Refusing to reset database "${dbName}". TEST_DATABASE_URL must point to a dedicated database whose name contains "test".`,
    );
  }
}

export async function createTestDb(): Promise<DbPool> {
  // Use a real PostgreSQL instance when TEST_DATABASE_URL is configured; otherwise run
  // real PostgreSQL compiled to WASM via PGlite (supports PL/pgSQL triggers, views, partial indexes).
  if (process.env.TEST_DATABASE_URL) {
    assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
    const pool = createPgPool(process.env.TEST_DATABASE_URL);
    await pool.exec!('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
    return pool;
  }

  const pglite = new PGlite();

  const client: DbClient = {
    async query<T extends QueryResultRow = QueryResultRow>(
      text: string,
      values?: unknown[],
    ): Promise<QueryResult<T>> {
      const res = await pglite.query<T>(text, values);
      return {
        rows: res.rows,
        rowCount: res.affectedRows ?? res.rows.length,
      };
    },
    async exec(sql: string): Promise<void> {
      await pglite.exec(sql);
    },
  };

  return {
    query: client.query.bind(client),
    exec: client.exec?.bind(client),
    async withTransaction<T>(fn: (txClient: DbClient) => Promise<T>): Promise<T> {
      await pglite.exec('BEGIN');
      try {
        const result = await fn(client);
        await pglite.exec('COMMIT');
        return result;
      } catch (err) {
        await pglite.exec('ROLLBACK');
        throw err;
      }
    },
    async close(): Promise<void> {
      await pglite.close();
    },
  };
}

export async function createMigratedTestDb(): Promise<DbPool> {
  const db = await createTestDb();
  await runMigrations(db, getMigrationsDir());
  return db;
}
