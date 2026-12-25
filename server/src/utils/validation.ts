import { AppError } from '../middleware/errorHandler.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POSITIVE_INT_RE = /^[1-9]\d*$/;

export function parsePositiveIntId(raw: unknown, label = 'ID'): number {
  const value = String(raw ?? '').trim();
  if (!POSITIVE_INT_RE.test(value)) {
    throw new AppError(400, `Invalid ${label}.`);
  }
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new AppError(400, `Invalid ${label}.`);
  }
  return num;
}

export function parseBigIntIdString(raw: unknown, label = 'ID'): string {
  const value = String(raw ?? '').trim();
  if (!POSITIVE_INT_RE.test(value)) {
    throw new AppError(400, `Invalid ${label}.`);
  }
  return value;
}

export function parseUuid(raw: unknown, label = 'file ID'): string {
  const value = String(raw ?? '').trim();
  if (!UUID_RE.test(value)) {
    throw new AppError(400, `Invalid ${label}.`);
  }
  return value.toLowerCase();
}

export function getPgErrorCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    return err.code;
  }
  return undefined;
}
