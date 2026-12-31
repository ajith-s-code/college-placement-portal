import { randomBytes } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import type request from 'supertest';
import {
  TOTP_DIGITS,
  TOTP_ISSUER,
  TOTP_PERIOD_SECONDS,
  encryptMfaSecret,
  generateTotpSecretBase32,
  parseMfaEncryptionKey,
} from '../../src/auth/mfa.js';
import type { DbPool } from '../../src/db/types.js';

export const TEST_MFA_KEY = randomBytes(32).toString('base64');

export function generateTotpCode(secretBase32: string, email: string, stepOffset = 0): string {
  const totp = new OTPAuth.TOTP({
    issuer: TOTP_ISSUER,
    label: email,
    algorithm: 'SHA1',
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
  const timestamp = Date.now() + stepOffset * TOTP_PERIOD_SECONDS * 1000;
  return totp.generate({ timestamp });
}

/**
 * Completes MFA setup or verification for a test supertest agent right after /api/auth/login.
 * If the login response indicates `mfaRequired: false` (e.g. student/coordinator/demo officer),
 * this is a no-op.
 */
export async function completeMfaIfRequired(
  agent: request.SuperAgentTest,
  loginBody: {
    user: { email: string };
    csrfToken: string;
    mfaRequired?: boolean;
    mfaEnrolled?: boolean;
  },
  existingSecretBase32?: string,
  stepOffset = 0,
): Promise<{ secretBase32?: string; recoveryCodes?: string[]; csrfToken: string }> {
  if (!loginBody.mfaRequired) {
    return { csrfToken: loginBody.csrfToken };
  }

  if (!loginBody.mfaEnrolled) {
    const startRes = await agent
      .post('/api/auth/mfa/setup/start')
      .set('X-CSRF-Token', loginBody.csrfToken);
    if (startRes.status !== 200) {
      throw new Error(`MFA setup start failed (${startRes.status}): ${JSON.stringify(startRes.body)}`);
    }
    const secretBase32 = startRes.body.manualKey as string;
    const code = generateTotpCode(secretBase32, loginBody.user.email, stepOffset);
    const confirmRes = await agent
      .post('/api/auth/mfa/setup/confirm')
      .set('X-CSRF-Token', loginBody.csrfToken)
      .send({ code });
    if (confirmRes.status !== 200) {
      throw new Error(
        `MFA setup confirm failed (${confirmRes.status}): ${JSON.stringify(confirmRes.body)}`,
      );
    }
    return {
      secretBase32,
      recoveryCodes: confirmRes.body.recoveryCodes as string[],
      csrfToken: confirmRes.body.csrfToken as string,
    };
  }

  if (!existingSecretBase32) {
    throw new Error('Account already enrolled in MFA; existingSecretBase32 required.');
  }
  const code = generateTotpCode(existingSecretBase32, loginBody.user.email, stepOffset);
  const verifyRes = await agent
    .post('/api/auth/mfa/verify')
    .set('X-CSRF-Token', loginBody.csrfToken)
    .send({ code });
  if (verifyRes.status !== 200) {
    throw new Error(`MFA verify failed (${verifyRes.status}): ${JSON.stringify(verifyRes.body)}`);
  }
  return {
    secretBase32: existingSecretBase32,
    csrfToken: verifyRes.body.csrfToken as string,
  };
}

/**
 * Seeds an already-enrolled encrypted MFA secret on a user directly in the test DB.
 */
export async function seedEnrolledMfa(
  db: DbPool,
  userId: string,
  keyRaw: string = TEST_MFA_KEY,
): Promise<string> {
  const secretBase32 = generateTotpSecretBase32();
  const encrypted = encryptMfaSecret(secretBase32, parseMfaEncryptionKey(keyRaw));
  await db.query(
    'UPDATE users SET mfa_enabled = TRUE, mfa_secret_encrypted = $2, mfa_enrolled_at = now() WHERE id = $1',
    [userId, encrypted],
  );
  return secretBase32;
}
