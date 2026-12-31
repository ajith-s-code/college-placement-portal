import { createHash, randomUUID } from 'node:crypto';
import { basename, extname } from 'node:path';
import { AppError } from '../middleware/errorHandler.js';

export type AllowedFileType = 'pdf' | 'png' | 'jpeg' | 'webp' | 'docx' | 'xlsx';

export interface ValidatedUpload {
  storageKey: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  detectedType: AllowedFileType;
}

const MIME_BY_TYPE: Record<AllowedFileType, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

const EXT_BY_TYPE: Record<AllowedFileType, string[]> = {
  pdf: ['.pdf'],
  png: ['.png'],
  jpeg: ['.jpg', '.jpeg'],
  webp: ['.webp'],
  docx: ['.docx'],
  xlsx: ['.xlsx'],
};

export function sanitizeOriginalFilename(rawName: string): string {
  // Remove directory segments, control chars, quotes, and CRLF.
  const base = basename(rawName.replace(/\\/g, '/'));
  const cleaned = base
    .replace(/[\r\n\0-\x1f\x7f"\\/:*?<>|]+/g, '_')
    .trim()
    .slice(0, 180);
  return cleaned || 'download';
}

export function detectFileTypeFromMagicBytes(buffer: Buffer): AllowedFileType | null {
  if (buffer.length < 4) {
    return null;
  }

  // PDF: %PDF-
  if (
    buffer.length >= 5 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return 'pdf';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'png';
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpeg';
  }

  // WebP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return 'webp';
  }

  // OOXML (ZIP container): PK\x03\x04 — inspect archive entries to distinguish DOCX vs XLSX.
  if (
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  ) {
    const sample = buffer.subarray(0, Math.min(buffer.length, 65_536)).toString('latin1');
    if (sample.includes('word/')) {
      return 'docx';
    }
    if (sample.includes('xl/')) {
      return 'xlsx';
    }
    return null;
  }

  return null;
}

export function validateUploadedFile(params: {
  file: Express.Multer.File | undefined;
  allowedTypes: ReadonlyArray<AllowedFileType>;
  maxBytes: number;
  label: string;
}): ValidatedUpload {
  const { file, allowedTypes, maxBytes, label } = params;
  if (!file) {
    throw new AppError(400, `Please attach a ${label} file.`);
  }
  if (file.size <= 0 || file.buffer.length === 0) {
    throw new AppError(400, `The ${label} file is empty.`);
  }
  if (file.size > maxBytes || file.buffer.length > maxBytes) {
    throw new AppError(413, `The ${label} file exceeds the maximum allowed size.`);
  }

  const detected = detectFileTypeFromMagicBytes(file.buffer);
  if (!detected || !allowedTypes.includes(detected)) {
    throw new AppError(
      400,
      `Unsupported ${label} file type. Allowed types: ${allowedTypes.join(', ').toUpperCase()}.`,
    );
  }

  const originalName = sanitizeOriginalFilename(file.originalname);
  const ext = extname(originalName).toLowerCase();
  if (!EXT_BY_TYPE[detected].includes(ext)) {
    throw new AppError(
      400,
      `File extension does not match actual ${detected.toUpperCase()} file content.`,
    );
  }

  return {
    storageKey: randomUUID(),
    originalName,
    mimeType: MIME_BY_TYPE[detected],
    sizeBytes: file.buffer.length,
    sha256: createHash('sha256').update(file.buffer).digest('hex'),
    detectedType: detected,
  };
}

export function validateCsvFile(params: {
  file: Express.Multer.File | undefined;
  maxBytes: number;
}): Buffer {
  const { file, maxBytes } = params;
  if (!file) {
    throw new AppError(400, 'Please upload a CSV file.');
  }
  if (file.size <= 0 || file.buffer.length === 0) {
    throw new AppError(400, 'The CSV file is empty.');
  }
  if (file.size > maxBytes || file.buffer.length > maxBytes) {
    throw new AppError(413, 'The CSV file exceeds the maximum allowed size.');
  }

  const originalName = sanitizeOriginalFilename(file.originalname);
  if (extname(originalName).toLowerCase() !== '.csv') {
    throw new AppError(400, 'Only .csv files are accepted.');
  }

  // Reject binary payloads masquerading as CSV (e.g. NUL bytes or PDF/ZIP magic headers).
  if (file.buffer.includes(0x00) || detectFileTypeFromMagicBytes(file.buffer) !== null) {
    throw new AppError(400, 'The uploaded file is not valid plain-text CSV content.');
  }

  return file.buffer;
}
