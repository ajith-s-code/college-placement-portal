import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DbClient, DbPool } from './types.js';

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

const LEADING_TX_RE = /^((?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*)BEGIN\s*;/i;
const TRAILING_TX_RE = /COMMIT\s*;((?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*)$/i;

/**
 * Strips an outer top-level BEGIN; ... COMMIT; wrapper in memory so the migration SQL
 * AND the schema_migrations record always execute inside ONE atomic transaction,
 * without ever modifying the migration file on disk (e.g. 001_initial_schema.sql).
 */
export function unwrapOuterTransaction(sql: string): string {
  const leadMatch = LEADING_TX_RE.exec(sql);
  const trailMatch = TRAILING_TX_RE.exec(sql);

  if (leadMatch && trailMatch) {
    const startIdx = leadMatch[0].length;
    const endIdx = trailMatch.index;
    const inner = sql.slice(startIdx, endIdx);

    // Guard against unexpected extra standalone BEGIN;/COMMIT; outside PL/pgSQL blocks.
    const innerWithoutStringsAndComments = inner
      .replace(/--.*$/gm, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\$\$[\s\S]*?\$\$/g, '')
      .replace(/'(?:''|[^'])*'/g, '');
    if (/(?:^|;)\s*(BEGIN|COMMIT|ROLLBACK)\s*;/i.test(innerWithoutStringsAndComments)) {
      throw new Error(
        'Migration contains multiple transaction control statements and cannot be wrapped atomically.',
      );
    }

    return `${leadMatch[1]}${inner}${trailMatch[1]}`;
  }

  return sql;
}

async function execSql(client: DbClient, sql: string): Promise<void> {
  if (typeof client.exec === 'function') {
    await client.exec(sql);
  } else {
    await client.query(sql);
  }
}

export async function runMigrations(
  db: DbPool,
  migrationsDir: string,
): Promise<MigrationResult> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    TEXT PRIMARY KEY,
      checksum   TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  const files = (await readdir(migrationsDir))
    .filter((file) => /^\d+_.+\.sql$/.test(file))
    .sort((a, b) => a.localeCompare(b));

  const existingResult = await db.query<{ version: string; checksum: string }>(
    'SELECT version, checksum FROM schema_migrations ORDER BY version',
  );
  const existing = new Map(existingResult.rows.map((r) => [r.version, r.checksum]));

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const file of files) {
    const rawSql = await readFile(join(migrationsDir, file), 'utf8');
    // Always hash the untouched file contents on disk.
    const checksum = sha256(rawSql);
    const previousChecksum = existing.get(file);

    if (previousChecksum !== undefined) {
      if (previousChecksum !== checksum) {
        throw new Error(
          `Migration checksum mismatch for ${file}. Applied migrations must never be modified; create a new migration instead.`,
        );
      }
      skipped.push(file);
      continue;
    }

    const executableSql = unwrapOuterTransaction(rawSql);

    await db.withTransaction(async (client) => {
      await execSql(client, executableSql);
      await client.query(
        'INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)',
        [file, checksum],
      );
    });

    applied.push(file);
  }

  return { applied, skipped };
}
