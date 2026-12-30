import { timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { cleanupExpiredAuthRecords } from '../auth/cleanup.js';
import type { DbPool } from '../db/types.js';

function isAuthorizedCronRequest(authHeader: string | undefined, secret: string | undefined): boolean {
  if (!secret || !secret.trim()) return false;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const supplied = Buffer.from(authHeader.slice('Bearer '.length), 'utf8');
  const expected = Buffer.from(secret.trim(), 'utf8');
  if (supplied.length !== expected.length) return false;
  return timingSafeEqual(supplied, expected);
}

export function createInternalRouter(db: DbPool, cronSecret: string | undefined): Router {
  const router = Router();

  router.get('/cleanup', async (req, res) => {
    if (!isAuthorizedCronRequest(req.headers.authorization, cronSecret)) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }

    const result = await cleanupExpiredAuthRecords(db);
    res.status(200).json({ status: 'ok', ...result });
  });

  return router;
}
