import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import QRCode from 'qrcode';
import type { UserRole } from './sessions.js';

export const TOTP_ISSUER = 'College Placement Portal';
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
export const TOTP_WINDOW = 1;
export const RECOVERY_CODE_COUNT = 10;
export const MFA_PENDING_MINUTES = 10;

const RECOVERY_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const CIPHER_PREFIX = 'v1:';

/**
 * Parses a 32-byte AES-256-GCM key from either 64-character hex or base64.
 * Never includes the raw key value in thrown error messages.
 */
export function parseMfaEncryptionKey(rawKey: string | undefined): Buffer {
  const trimmed = rawKey?.trim() ?? '';
  if (!trimmed) {
    throw new Error(
      'MFA_ENCRYPTION_KEY is not configured. Set a 32-byte base64 or 64-char hex key in .env.',
    );
  }
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const decoded = Buffer.from(trimmed, 'base64');
  if (decoded.length === 32) {
    return decoded;
  }
  throw new Error('MFA_ENCRYPTION_KEY must decode to exactly 32 bytes (base64 or 64-char hex).');
}

export function encryptMfaSecret(secretBase32: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(secretBase32, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${CIPHER_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${ciphertext.toString('base64')}`;
}

export function decryptMfaSecret(encrypted: string, key: Buffer): string {
  if (!encrypted.startsWith(CIPHER_PREFIX)) {
    throw new Error('Unsupported encrypted MFA secret format.');
  }
  const parts = encrypted.slice(CIPHER_PREFIX.length).split(':');
  if (parts.length !== 3) {
    throw new Error('Corrupted encrypted MFA secret.');
  }
  const [ivB64, tagB64, dataB64] = parts as [string, string, string];
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(dataB64, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString('utf8');
}

export function generateTotpSecretBase32(): string {
  const secret = new OTPAuth.Secret({ size: 20 });
  return secret.base32;
}

export function buildTotpInstance(params: { email: string; secretBase32: string }): OTPAuth.TOTP {
  return new OTPAuth.TOTP({
    issuer: TOTP_ISSUER,
    label: params.email,
    algorithm: 'SHA1',
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
    secret: OTPAuth.Secret.fromBase32(params.secretBase32),
  });
}

export async function renderQrDataUrl(otpauthUri: string): Promise<string> {
  return QRCode.toDataURL(otpauthUri, {
    width: 220,
    margin: 1,
    errorCorrectionLevel: 'M',
  });
}

/**
 * Validates a 6-digit TOTP code and returns its matched RFC 6238 time-step integer
 * for replay prevention, or null when invalid.
 */
export function verifyTotpCode(params: {
  email: string;
  secretBase32: string;
  code: string;
  timestampMs?: number;
}): { valid: true; step: number } | { valid: false } {
  const normalized = params.code.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(normalized)) {
    return { valid: false };
  }
  const nowMs = params.timestampMs ?? Date.now();
  const totp = buildTotpInstance({ email: params.email, secretBase32: params.secretBase32 });
  const delta = totp.validate({
    token: normalized,
    window: TOTP_WINDOW,
    timestamp: nowMs,
  });
  if (delta === null) {
    return { valid: false };
  }
  const currentStep = Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS);
  return { valid: true, step: currentStep + delta };
}

export function generateRecoveryCodes(count: number = RECOVERY_CODE_COUNT): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    let raw = '';
    for (let j = 0; j < 8; j += 1) {
      raw += RECOVERY_ALPHABET[randomInt(0, RECOVERY_ALPHABET.length)];
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4)}`);
  }
  return codes;
}

export function normalizeRecoveryCode(raw: string): string {
  return raw.toUpperCase().replace(/[\s-]+/g, '');
}

export function hashRecoveryCode(userId: string, rawCode: string, key: Buffer): string {
  const normalized = normalizeRecoveryCode(rawCode);
  return createHmac('sha256', key)
    .update(`mfa-recovery-v1:${userId}:${normalized}`)
    .digest('hex');
}

export function timingSafeHexEquals(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) {
    return false;
  }
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Determines whether two-step login is mandatory for an account.
 * - Placement Officer (`admin`) and Super Admin (`super_admin`) always require it.
 * - Exception: in DEMO_MODE only, the single shared demo Officer login skips it.
 *   Super Admin never skips it, and real production (DEMO_MODE=false) always requires both.
 */
export function isMfaRequiredForUser(
  user: { role: UserRole; email: string },
  opts: { demoMode: boolean; demoOfficerEmail: string },
): boolean {
  if (user.role !== 'admin' && user.role !== 'super_admin') {
    return false;
  }
  if (
    opts.demoMode &&
    user.role === 'admin' &&
    user.email.toLowerCase() === opts.demoOfficerEmail.trim().toLowerCase()
  ) {
    return false;
  }
  return true;
}
