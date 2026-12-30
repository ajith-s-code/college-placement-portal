import pg from 'pg';
import type { DbClient, DbPool, QueryResult, QueryResultRow } from './types.js';

const { Pool } = pg;

export interface PgPoolOptions {
  max?: number;
  idleTimeoutMillis?: number;
  connectionTimeoutMillis?: number;
}

export function createPgPool(connectionString: string, options: PgPoolOptions = {}): DbPool {
  const pool = new Pool({
    connectionString,
    max: options.max ?? 20,
    idleTimeoutMillis: options.idleTimeoutMillis ?? 30_000,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 10_000,
  });

  const wrapClient = (client: pg.PoolClient): DbClient => ({
    async query<T extends QueryResultRow = QueryResultRow>(
      text: string,
      values?: unknown[],
    ): Promise<QueryResult<T>> {
      const result = await client.query<T>(text, values);
      return { rows: result.rows, rowCount: result.rowCount };
    },
    async exec(sql: string): Promise<void> {
      await client.query(sql);
    },
  });

  return {
    async query<T extends QueryResultRow = QueryResultRow>(
      text: string,
      values?: unknown[],
    ): Promise<QueryResult<T>> {
      const result = await pool.query<T>(text, values);
      return { rows: result.rows, rowCount: result.rowCount };
    },
    async exec(sql: string): Promise<void> {
      await pool.query(sql);
    },
    async withTransaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const value = await fn(wrapClient(client));
        await client.query('COMMIT');
        return value;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
    async close(): Promise<void> {
      await pool.end();
    },
  };
}
