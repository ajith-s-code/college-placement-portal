import type { DbClient } from '../db/types.js';

export async function writeAuditLog(
  client: DbClient,
  entry: {
    actorId: string | null;
    action: string;
    details?: Record<string, unknown>;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_log (actor_id, action, details)
     VALUES ($1, $2, $3::jsonb)`,
    [entry.actorId, entry.action, entry.details ? JSON.stringify(entry.details) : null],
  );
}
