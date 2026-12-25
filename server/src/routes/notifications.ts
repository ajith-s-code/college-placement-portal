import { Router } from 'express';
import type { DbPool } from '../db/types.js';
import { requirePasswordChanged } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { buildPaginated, parsePagination } from '../utils/pagination.js';
import { parseBigIntIdString } from '../utils/validation.js';

export interface NotificationsRouterDeps {
  db: DbPool;
}

/**
 * Strictly scoped to req.auth.user.id — users can only read/mark their own notifications.
 */
export function createNotificationsRouter(deps: NotificationsRouterDeps): Router {
  const router = Router();
  router.use(requirePasswordChanged);

  router.get('/', async (req, res) => {
    const userId = req.auth!.user.id;
    const pagination = parsePagination(req.query);
    const unreadOnly = req.query.unreadOnly === 'true';

    const whereClause = unreadOnly ? 'WHERE user_id = $1 AND is_read = FALSE' : 'WHERE user_id = $1';
    const totalRes = await deps.db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM notifications ${whereClause}`,
      [userId],
    );

    const rowsRes = await deps.db.query<{
      id: string;
      drive_id: string | null;
      subject: string;
      message: string;
      is_read: boolean;
      created_at: string;
    }>(
      `SELECT
         id::text AS id,
         drive_id::text AS drive_id,
         subject,
         message,
         is_read,
         created_at::text AS created_at
       FROM notifications
       ${whereClause}
       ORDER BY created_at DESC, id DESC
       LIMIT $2 OFFSET $3`,
      [userId, pagination.limit, pagination.offset],
    );

    res.status(200).json(
      buildPaginated(
        rowsRes.rows.map((r) => ({
          id: r.id,
          driveId: r.drive_id,
          subject: r.subject,
          message: r.message,
          isRead: r.is_read,
          createdAt: r.created_at,
        })),
        Number(totalRes.rows[0]!.count),
        pagination,
      ),
    );
  });

  router.get('/unread-count', async (req, res) => {
    const userId = req.auth!.user.id;
    const countRes = await deps.db.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM notifications WHERE user_id = $1 AND is_read = FALSE',
      [userId],
    );
    res.status(200).json({ unreadCount: Number(countRes.rows[0]!.count) });
  });

  router.post('/:id/read', async (req, res) => {
    const userId = req.auth!.user.id;
    const id = parseBigIntIdString(req.params.id, 'notification ID');

    const updated = await deps.db.query(
      `UPDATE notifications
       SET is_read = TRUE
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [id, userId],
    );
    if (!updated.rows[0]) {
      throw new AppError(404, 'Notification not found.');
    }
    res.status(200).json({ message: 'Marked as read.' });
  });

  router.post('/read-all', async (req, res) => {
    const userId = req.auth!.user.id;
    await deps.db.query(
      'UPDATE notifications SET is_read = TRUE WHERE user_id = $1 AND is_read = FALSE',
      [userId],
    );
    res.status(200).json({ message: 'All notifications marked as read.' });
  });

  return router;
}
