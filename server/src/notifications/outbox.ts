import type { DbClient } from '../db/types.js';

export interface EnqueueOutboxEmailInput {
  to: string;
  subject: string;
  text: string;
}

/**
 * Queues a transactional email (such as staff activation or password reset)
 * for delivery by the background NotificationWorker. Kept separate from the
 * in-app `notifications` table so single-use links never appear in Alerts.
 */
export async function enqueueOutboxEmail(
  client: DbClient,
  input: EnqueueOutboxEmailInput,
): Promise<void> {
  await client.query(
    `INSERT INTO email_outbox (to_email, subject, body_text, email_status, next_retry_at)
     VALUES ($1, $2, $3, 'pending', now())`,
    [input.to, input.subject, input.text],
  );
}
