import { Router } from 'express';
import type { DbPool } from '../db/types.js';

export interface PublicAppConfig {
  demoMode: boolean;
  uploadsEnabled: boolean;
  emailEnabled: boolean;
}

export function createHealthRouter(db: DbPool, publicConfig?: PublicAppConfig): Router {
  const router = Router();

  router.get('/health', async (_req, res, next) => {
    try {
      await db.query('SELECT 1');
      res.status(200).json({ status: 'ok' });
    } catch (err) {
      next(err);
    }
  });

  router.get('/config', (_req, res) => {
    res.status(200).json(
      publicConfig ?? {
        demoMode: false,
        uploadsEnabled: true,
        emailEnabled: true,
      },
    );
  });

  return router;
}
