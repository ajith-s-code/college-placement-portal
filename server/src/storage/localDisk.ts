import { createReadStream } from 'node:fs';
import { access, mkdir, unlink, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';
import type { FileStorage } from './types.js';

// Storage keys are always strictly opaque lowercase UUIDs (no extensions, no slashes, no dots).
const SAFE_KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function assertSafeStorageKey(key: string): void {
  if (!SAFE_KEY_RE.test(key)) {
    throw new Error('Invalid storage key.');
  }
}

export class LocalDiskStorage implements FileStorage {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = resolve(rootDir);
  }

  private resolveSafePath(key: string): string {
    assertSafeStorageKey(key);
    const fullPath = resolve(this.rootDir, key);
    const prefix = this.rootDir.endsWith(sep) ? this.rootDir : `${this.rootDir}${sep}`;
    if (!fullPath.startsWith(prefix)) {
      throw new Error('Resolved storage path escapes root directory.');
    }
    return fullPath;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const target = this.resolveSafePath(key);
    await mkdir(this.rootDir, { recursive: true });
    await writeFile(target, data, { flag: 'wx' });
  }

  async getStream(key: string): Promise<Readable> {
    const target = this.resolveSafePath(key);
    await access(target);
    return createReadStream(target);
  }

  async delete(key: string): Promise<void> {
    const target = this.resolveSafePath(key);
    try {
      await unlink(target);
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
        return;
      }
      throw err;
    }
  }

  async exists(key: string): Promise<boolean> {
    const target = this.resolveSafePath(key);
    try {
      await access(target);
      return true;
    } catch {
      return false;
    }
  }
}
