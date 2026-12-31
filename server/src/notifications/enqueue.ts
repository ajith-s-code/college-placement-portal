import type { DbClient } from '../db/types.js';
import { formatIndiaDateTime } from '../utils/time.js';

export interface EnqueueNotificationInput {
  userId: string;
  driveId: string | null;
  subject: string;
  message: string;
  eventKey: string;
}

/**
 * Inserts an in-app + queued email notification idempotently.
 * Repeated calls with the same (userId, eventKey) create ZERO duplicates.
 */
export async function enqueueNotification(
  client: DbClient,
  input: EnqueueNotificationInput,
): Promise<boolean> {
  const res = await client.query(
    `INSERT INTO notifications (
       user_id, drive_id, subject, message, event_key, email_status, next_retry_at
     )
     VALUES ($1, $2, $3, $4, $5, 'pending', now())
     ON CONFLICT (user_id, event_key) WHERE event_key IS NOT NULL
     DO NOTHING`,
    [input.userId, input.driveId, input.subject, input.message, input.eventKey],
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Enqueues drive-published notifications for every currently eligible student
 * using the eligible_drives view as the single source of truth.
 */
export async function enqueueDrivePublishedNotifications(
  client: DbClient,
  driveId: string,
): Promise<number> {
  const driveRes = await client.query<{
    title: string;
    company_name: string;
    deadline: string;
    location: string | null;
  }>(
    `SELECT d.title, c.name AS company_name, d.deadline::text AS deadline, d.location
     FROM drives d
     JOIN companies c ON c.id = d.company_id
     WHERE d.id = $1`,
    [driveId],
  );
  const drive = driveRes.rows[0];
  if (!drive) {
    return 0;
  }

  const subject = `New drive open: ${drive.company_name} — ${drive.title}`;
  const locationPart = drive.location ? ` Location: ${drive.location}.` : '';
  const deadlineLabel = formatIndiaDateTime(drive.deadline);
  const message = `${drive.company_name} is hiring for ${drive.title}.${locationPart} Registration closes on ${deadlineLabel}.`;
  const eventKey = `drive_published:${driveId}`;

  const res = await client.query(
    `INSERT INTO notifications (
       user_id, drive_id, subject, message, event_key, email_status, next_retry_at
     )
     SELECT e.student_id, $1, $2, $3, $4, 'pending', now()
     FROM eligible_drives e
     WHERE e.drive_id = $1
     ON CONFLICT (user_id, event_key) WHERE event_key IS NOT NULL
     DO NOTHING`,
    [driveId, subject, message, eventKey],
  );
  return res.rowCount ?? 0;
}

/**
 * Enqueues a notification for every active registered student on a drive.
 * Excludes withdrawn applications and rejected company-form submissions.
 */
export async function enqueueRegisteredStudentsNotification(
  client: DbClient,
  params: {
    driveId: string;
    subject: string;
    message: string;
    eventKey: string;
  },
): Promise<number> {
  const res = await client.query(
    `INSERT INTO notifications (
       user_id, drive_id, subject, message, event_key, email_status, next_retry_at
     )
     SELECT DISTINCT a.student_id, $1::bigint, $2::text, $3::text, $4::text, 'pending'::email_delivery_status, now()
     FROM applications a
     JOIN drives d ON d.id = a.drive_id
     JOIN users u ON u.id = a.student_id AND u.is_active AND u.deleted_at IS NULL
     LEFT JOIN drive_form_tracking ft
       ON ft.drive_id = a.drive_id AND ft.student_id = a.student_id
     WHERE a.drive_id = $1::bigint
       AND a.status <> 'withdrawn'
       AND (d.registration_type = 'in_portal' OR ft.form_status IN ('submitted', 'confirmed'))
     ON CONFLICT (user_id, event_key) WHERE event_key IS NOT NULL
     DO NOTHING`,
    [params.driveId, params.subject, params.message, params.eventKey],
  );
  return res.rowCount ?? 0;
}
