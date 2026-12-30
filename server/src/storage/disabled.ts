import type { Readable } from 'node:stream';
import { AppError } from '../middleware/errorHandler.js';
import type { FileStorage } from './types.js';

/**
 * Storage implementation used when UPLOADS_ENABLED=false (e.g. serverless demos).
 * Never creates directories or touches the local filesystem.
 */
export class DisabledStorage implements FileStorage {
  async put(_key: string, _data: Buffer): Promise<void> {
    throw new AppError(403, 'File uploads are disabled in this demo.');
  }

  async getStream(_key: string): Promise<Readable> {
    throw new AppError(404, 'File uploads are disabled in this demo.');
  }

  async exists(_key: string): Promise<boolean> {
    return false;
  }

  async delete(_key: string): Promise<void> {
    // No-op: nothing is stored on disk when uploads are disabled.
  }
}
