import argon2 from 'argon2';
import type { DbPool } from './types.js';

export interface SuperAdminInput {
  name: string;
  email: string;
  password: string;
}

export interface BootstrapResult {
  created: boolean;
  userId: string;
  email: string;
}

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
}

export async function bootstrapSuperAdmin(
  db: DbPool,
  input: SuperAdminInput,
): Promise<BootstrapResult> {
  const normalizedEmail = input.email.trim().toLowerCase();

  return db.withTransaction(async (client) => {
    const existing = await client.query<{ id: string; role: string }>(
      'SELECT id::text AS id, role::text AS role FROM users WHERE lower(email) = $1',
      [normalizedEmail],
    );

    if (existing.rows[0]) {
      if (existing.rows[0].role !== 'super_admin') {
        throw new Error(
          `Cannot bootstrap super_admin: email ${normalizedEmail} already belongs to role ${existing.rows[0].role}.`,
        );
      }
      return {
        created: false,
        userId: existing.rows[0].id,
        email: normalizedEmail,
      };
    }

    const passwordHash = await hashPassword(input.password);
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO users (
         name, email, password_hash, role, department_id,
         must_change_password, is_active, activated_at
       )
       VALUES ($1, $2, $3, 'super_admin', NULL, FALSE, TRUE, now())
       RETURNING id::text AS id`,
      [input.name.trim(), normalizedEmail, passwordHash],
    );

    const userId = inserted.rows[0]!.id;

    await client.query(
      `INSERT INTO audit_log (actor_id, action, details)
       VALUES ($1, 'super_admin.bootstrapped', $2::jsonb)`,
      [userId, JSON.stringify({ email: normalizedEmail })],
    );

    return {
      created: true,
      userId,
      email: normalizedEmail,
    };
  });
}
