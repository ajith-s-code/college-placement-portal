import { randomUUID } from 'node:crypto';
import type { DbPool } from '../db/types.js';
import type { Mailer } from '../mail/mailer.js';

export interface NotificationWorkerOptions {
  db: DbPool;
  mailer: Mailer;
  workerId?: string;
  batchSize?: number;
  maxAttempts?: number;
  leaseSeconds?: number;
  baseBackoffSeconds?: number;
  pollIntervalMs?: number;
}

export interface WorkerTickResult {
  claimed: number;
  sent: number;
  retried: number;
  failed: number;
}

type ClaimedNotification = {
  id: string;
  email: string;
  subject: string;
  message: string;
  email_attempts: number;
};

/**
 * Claims a batch of due notifications atomically using FOR UPDATE SKIP LOCKED
 * and a short time-limited lease (claimed_until). Safe for multiple concurrent
 * workers and automatically recovers if a worker crashes midway.
 */
export async function claimDueNotifications(
  db: DbPool,
  params: { workerId: string; batchSize: number; leaseSeconds: number },
): Promise<ClaimedNotification[]> {
  return db.withTransaction(async (client) => {
    const res = await client.query<ClaimedNotification>(
      `WITH due AS (
         SELECT id
         FROM notifications
         WHERE email_status IN ('pending', 'retry')
           AND next_retry_at <= now()
           AND (claimed_until IS NULL OR claimed_until < now())
         ORDER BY next_retry_at ASC, id ASC
         LIMIT $2
         FOR UPDATE SKIP LOCKED
       )
       UPDATE notifications n
       SET
         claimed_by = $1,
         claimed_until = now() + make_interval(secs => $3::int)
       FROM due, users u
       WHERE n.id = due.id AND u.id = n.user_id
       RETURNING
         n.id::text AS id,
         u.email,
         n.subject,
         n.message,
         n.email_attempts`,
      [params.workerId, params.batchSize, params.leaseSeconds],
    );
    return res.rows;
  });
}

type ClaimedOutboxEmail = {
  id: string;
  to_email: string;
  subject: string;
  body_text: string;
  email_attempts: number;
};

/**
 * Claims a batch of due outbox emails atomically using FOR UPDATE SKIP LOCKED
 * and a short time-limited lease (claimed_until).
 */
export async function claimDueOutboxEmails(
  db: DbPool,
  params: { workerId: string; batchSize: number; leaseSeconds: number },
): Promise<ClaimedOutboxEmail[]> {
  return db.withTransaction(async (client) => {
    const res = await client.query<ClaimedOutboxEmail>(
      `WITH due AS (
         SELECT id
         FROM email_outbox
         WHERE email_status IN ('pending', 'retry')
           AND next_retry_at <= now()
           AND (claimed_until IS NULL OR claimed_until < now())
         ORDER BY next_retry_at ASC, id ASC
         LIMIT $2
         FOR UPDATE SKIP LOCKED
       )
       UPDATE email_outbox o
       SET
         claimed_by = $1,
         claimed_until = now() + make_interval(secs => $3::int)
       FROM due
       WHERE o.id = due.id
       RETURNING
         o.id::text AS id,
         o.to_email,
         o.subject,
         o.body_text,
         o.email_attempts`,
      [params.workerId, params.batchSize, params.leaseSeconds],
    );
    return res.rows;
  });
}

export class NotificationWorker {
  readonly workerId: string;
  private readonly db: DbPool;
  private readonly mailer: Mailer;
  private readonly batchSize: number;
  private readonly maxAttempts: number;
  private readonly leaseSeconds: number;
  private readonly baseBackoffSeconds: number;
  private readonly pollIntervalMs: number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(options: NotificationWorkerOptions) {
    this.db = options.db;
    this.mailer = options.mailer;
    this.workerId = options.workerId ?? `worker-${randomUUID().slice(0, 8)}`;
    this.batchSize = options.batchSize ?? 25;
    this.maxAttempts = options.maxAttempts ?? 5;
    this.leaseSeconds = options.leaseSeconds ?? 120;
    this.baseBackoffSeconds = options.baseBackoffSeconds ?? 30;
    this.pollIntervalMs = options.pollIntervalMs ?? 5000;
  }

  async runOnce(): Promise<WorkerTickResult> {
    const claimed = await claimDueNotifications(this.db, {
      workerId: this.workerId,
      batchSize: this.batchSize,
      leaseSeconds: this.leaseSeconds,
    });

    let sent = 0;
    let retried = 0;
    let failed = 0;

    for (const item of claimed) {
      try {
        await this.mailer.sendMail({
          to: item.email,
          subject: item.subject,
          text: item.message,
        });

        await this.db.query(
          `UPDATE notifications
           SET
             email_status = 'sent',
             emailed_at = now(),
             email_attempts = email_attempts + 1,
             last_error = NULL,
             claimed_by = NULL,
             claimed_until = NULL
           WHERE id = $1 AND claimed_by = $2`,
          [item.id, this.workerId],
        );
        sent += 1;
      } catch (err) {
        const nextAttempts = item.email_attempts + 1;
        const exhausted = nextAttempts >= this.maxAttempts;
        const backoffSeconds = this.baseBackoffSeconds * 2 ** Math.min(item.email_attempts, 6);
        const errorMessage = (err instanceof Error ? err.message : 'Email delivery failed').slice(
          0,
          500,
        );

        await this.db.query(
          `UPDATE notifications
           SET
             email_status = $3::email_delivery_status,
             email_attempts = $4,
             next_retry_at = CASE
               WHEN $3 = 'retry' THEN now() + make_interval(secs => $5::int)
               ELSE next_retry_at
             END,
             last_error = $6,
             claimed_by = NULL,
             claimed_until = NULL
           WHERE id = $1 AND claimed_by = $2`,
          [
            item.id,
            this.workerId,
            exhausted ? 'failed' : 'retry',
            nextAttempts,
            backoffSeconds,
            errorMessage,
          ],
        );

        if (exhausted) {
          failed += 1;
        } else {
          retried += 1;
        }
      }
    }

    const outboxClaimed = await claimDueOutboxEmails(this.db, {
      workerId: this.workerId,
      batchSize: this.batchSize,
      leaseSeconds: this.leaseSeconds,
    });

    for (const item of outboxClaimed) {
      try {
        await this.mailer.sendMail({
          to: item.to_email,
          subject: item.subject,
          text: item.body_text,
        });

        await this.db.query(
          `UPDATE email_outbox
           SET
             email_status = 'sent',
             emailed_at = now(),
             email_attempts = email_attempts + 1,
             body_text = '',
             last_error = NULL,
             claimed_by = NULL,
             claimed_until = NULL
           WHERE id = $1 AND claimed_by = $2`,
          [item.id, this.workerId],
        );
        sent += 1;
      } catch (err) {
        const nextAttempts = item.email_attempts + 1;
        const exhausted = nextAttempts >= this.maxAttempts;
        const backoffSeconds = this.baseBackoffSeconds * 2 ** Math.min(item.email_attempts, 6);
        const errorMessage = (err instanceof Error ? err.message : 'Email delivery failed').slice(
          0,
          500,
        );

        await this.db.query(
          `UPDATE email_outbox
           SET
             email_status = $3::email_delivery_status,
             email_attempts = $4,
             next_retry_at = CASE
               WHEN $3 = 'retry' THEN now() + make_interval(secs => $5::int)
               ELSE next_retry_at
             END,
             body_text = CASE WHEN $3 = 'failed' THEN '' ELSE body_text END,
             last_error = $6,
             claimed_by = NULL,
             claimed_until = NULL
           WHERE id = $1 AND claimed_by = $2`,
          [
            item.id,
            this.workerId,
            exhausted ? 'failed' : 'retry',
            nextAttempts,
            backoffSeconds,
            errorMessage,
          ],
        );

        if (exhausted) {
          failed += 1;
        } else {
          retried += 1;
        }
      }
    }

    return {
      claimed: claimed.length + outboxClaimed.length,
      sent,
      retried,
      failed,
    };
  }

  start(): void {
    if (this.timer) {
      return;
    }
    const tick = async () => {
      if (this.running) {
        return;
      }
      this.running = true;
      try {
        await this.runOnce();
      } catch (err) {
        console.error('[notification-worker]', err instanceof Error ? err.message : err);
      } finally {
        this.running = false;
      }
    };

    void tick();
    this.timer = setInterval(() => void tick(), this.pollIntervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
