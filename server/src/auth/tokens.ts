import type { DbClient } from '../db/types.js';
import { generateOpaqueToken, sha256Hex } from './crypto.js';

export type AuthTokenPurpose = 'account_activation' | 'password_reset';

export async function issueAuthToken(
  client: DbClient,
  params: {
    userId: string;
    purpose: AuthTokenPurpose;
    ttlMinutes: number;
  },
): Promise<{ rawToken: string; tokenHash: string; expiresAt: Date }> {
  // Invalidate any previous unused tokens for the same user & purpose.
  await client.query(
    `UPDATE auth_tokens
     SET used_at = now()
     WHERE user_id = $1 AND purpose = $2::auth_token_purpose AND used_at IS NULL`,
    [params.userId, params.purpose],
  );

  const rawToken = generateOpaqueToken(32);
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + params.ttlMinutes * 60 * 1000);

  await client.query(
    `INSERT INTO auth_tokens (user_id, purpose, token_hash, expires_at)
     VALUES ($1, $2::auth_token_purpose, $3, $4)`,
    [params.userId, params.purpose, tokenHash, expiresAt.toISOString()],
  );

  return { rawToken, tokenHash, expiresAt };
}

export async function consumeAuthToken(
  client: DbClient,
  params: {
    rawToken: string;
    purpose: AuthTokenPurpose;
  },
): Promise<{ userId: string } | null> {
  const tokenHash = sha256Hex(params.rawToken);
  const res = await client.query<{ user_id: string }>(
    `UPDATE auth_tokens
     SET used_at = now()
     WHERE token_hash = $1
       AND purpose = $2::auth_token_purpose
       AND used_at IS NULL
       AND expires_at > now()
     RETURNING user_id::text AS user_id`,
    [tokenHash, params.purpose],
  );

  const row = res.rows[0];
  return row ? { userId: row.user_id } : null;
}
