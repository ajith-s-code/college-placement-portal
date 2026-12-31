import { createHash } from 'node:crypto';
import net from 'node:net';
import { writeAuditLog } from '../auth/audit.js';
import type { DbPool } from '../db/types.js';
import { AppError } from '../middleware/errorHandler.js';

export type VirusScanResult =
  | { status: 'skipped' }
  | { status: 'clean' }
  | { status: 'infected'; signature: string };

export interface VirusScanner {
  readonly enabled: boolean;
  scan(buffer: Buffer): Promise<VirusScanResult>;
}

export class VirusScannerUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VirusScannerUnavailableError';
  }
}

export function createNoopVirusScanner(): VirusScanner {
  return {
    enabled: false,
    async scan() {
      return { status: 'skipped' };
    },
  };
}

export interface ClamAvScannerOptions {
  host: string;
  port: number;
  timeoutMs: number;
}

const CHUNK_SIZE = 64 * 1024;

/**
 * Scans a Buffer via ClamAV's clamd TCP INSTREAM protocol using Node's built-in `net` module.
 * Fails closed (throws VirusScannerUnavailableError) on connection errors, timeouts,
 * or unexpected replies.
 */
export function createClamAvScanner(opts: ClamAvScannerOptions): VirusScanner {
  return {
    enabled: true,
    scan(buffer: Buffer): Promise<VirusScanResult> {
      return new Promise((resolve, reject) => {
        let settled = false;
        let response = '';
        let socket: net.Socket | null = null;

        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (socket) {
            socket.removeAllListeners();
            socket.destroy();
            socket = null;
          }
          fn();
        };

        const fail = (reason: string) =>
          finish(() => reject(new VirusScannerUnavailableError(reason)));

        const timer = setTimeout(() => {
          fail('ClamAV scan timed out.');
        }, opts.timeoutMs);

        socket = net.createConnection({ host: opts.host, port: opts.port });
        socket.setTimeout(opts.timeoutMs);

        socket.on('timeout', () => fail('ClamAV connection timed out.'));
        socket.on('error', (err) =>
          fail(`ClamAV connection failed: ${err.message || 'unknown error'}`),
        );

        socket.on('connect', () => {
          if (!socket || settled) return;
          socket.write('zINSTREAM\0');

          for (let offset = 0; offset < buffer.length; offset += CHUNK_SIZE) {
            const chunk = buffer.subarray(offset, Math.min(offset + CHUNK_SIZE, buffer.length));
            const lenHeader = Buffer.alloc(4);
            lenHeader.writeUInt32BE(chunk.length, 0);
            socket.write(lenHeader);
            socket.write(chunk);
          }

          // Zero-length chunk marks end of stream.
          socket.write(Buffer.alloc(4));
        });

        socket.on('data', (data) => {
          response += data.toString('utf8');
          if (response.includes('\0') || response.includes('\n')) {
            parseAndResolve();
          }
        });

        socket.on('end', () => {
          if (!settled) {
            parseAndResolve();
          }
        });

        function parseAndResolve() {
          const cleaned = response.replace(/\0/g, '').trim();
          if (/^stream:\s*OK$/i.test(cleaned)) {
            finish(() => resolve({ status: 'clean' }));
            return;
          }
          const foundMatch = /^stream:\s*(.+?)\s+FOUND$/i.exec(cleaned);
          if (foundMatch?.[1]) {
            finish(() =>
              resolve({ status: 'infected', signature: foundMatch[1]!.slice(0, 120) }),
            );
            return;
          }
          fail(`Unexpected ClamAV response: ${cleaned || '(empty)'}`);
        }
      });
    },
  };
}

/**
 * Scans an uploaded file buffer before storing it on disk or parsing it.
 * When scanning is enabled:
 * - Infected files are rejected with 400 (`malware_detected`).
 * - Scanner errors or timeouts fail closed with 503 (`virus_scanner_unavailable`).
 */
export async function assertFileIsClean(params: {
  scanner: VirusScanner;
  buffer: Buffer;
  label: string;
  db?: DbPool;
  actorId?: string | null;
}): Promise<void> {
  if (!params.scanner.enabled) {
    return;
  }

  let result: VirusScanResult;
  try {
    result = await params.scanner.scan(params.buffer);
  } catch (err) {
    if (params.db) {
      await writeAuditLog(params.db, {
        actorId: params.actorId ?? null,
        action: 'upload.scan_unavailable',
        details: {
          label: params.label,
          sizeBytes: params.buffer.length,
          sha256: createHash('sha256').update(params.buffer).digest('hex'),
          reason: err instanceof Error ? err.message.slice(0, 200) : 'scanner unavailable',
        },
      }).catch(() => {});
    }
    throw new AppError(
      503,
      'Upload scanning is temporarily unavailable. Your file was not saved. Please try again later.',
      { code: 'virus_scanner_unavailable' },
    );
  }

  if (result.status === 'infected') {
    if (params.db) {
      await writeAuditLog(params.db, {
        actorId: params.actorId ?? null,
        action: 'upload.malware_blocked',
        details: {
          label: params.label,
          sizeBytes: params.buffer.length,
          sha256: createHash('sha256').update(params.buffer).digest('hex'),
          signature: result.signature,
        },
      }).catch(() => {});
    }
    throw new AppError(
      400,
      `The ${params.label} file was rejected by virus scanning and was not saved.`,
      { code: 'malware_detected' },
    );
  }
}
