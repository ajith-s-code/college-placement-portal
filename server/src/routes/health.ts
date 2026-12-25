import { Router } from 'express';
import type { DbPool } from '../db/types.js';

export function createHealthRouter(db: DbPool): Router {
  const router = Router();

  router.get('/health', async (_req, res, next) => {
    try {
      await db.query('SELECT 1');
      res.status(200).json({ status: 'ok' });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
