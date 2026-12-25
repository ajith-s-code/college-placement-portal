import { PGlite } from '@electric-sql/pglite';
import { getMigrationsDir } from '../../src/config/env.js';
import { createPgPool, runMigrations, type DbClient, type DbPool, type QueryResult, type QueryResultRow } from '../../src/db/index.js';

export async function createTestDb(): Promise<DbPool> {
  // Use a real PostgreSQL instance when TEST_DATABASE_URL is configured; otherwise run
  // real PostgreSQL compiled to WASM via PGlite (supports PL/pgSQL triggers, views, partial indexes).
  if (process.env.TEST_DATABASE_URL) {
    return createPgPool(process.env.TEST_DATABASE_URL);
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
