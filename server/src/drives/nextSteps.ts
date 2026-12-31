import type { DbClient, DbPool } from '../db/types.js';
import { enqueueNotification } from '../notifications/enqueue.js';
import { isDeadlineBeforeDriveDateEndIst } from '../utils/time.js';

export const MAX_DRIVE_IMAGES = 5;
export const MAX_NEXT_STEP_IMAGES = 3;

export interface NextStepsImageView {
  id: string;
  fileId: string;
  url: string;
  fileName: string;
}

export interface NextStepsView {
  instructions: string;
  linkUrl: string | null;
  revision: number;
  postedAt: string;
  updatedAt: string;
  images: NextStepsImageView[];
}

export interface DriveImageView {
  id: string;
  fileId: string;
  url: string;
  fileName: string;
}

/**
 * Single source of truth for whether a student may view Next steps and Next steps images.
 *
 * Allowed:
 * - Active in-portal registrations with status in ('registered', 'shortlisted', 'selected').
 * - Company-form drives where form_status is 'submitted' or 'confirmed' (and not withdrawn/rejected),
 *   or an active application row exists (not withdrawn/rejected and form not rejected).
 *
 * Explicitly excluded:
 * - Rejected company form (form_status = 'rejected')
 * - Withdrawn application (status = 'withdrawn')
 * - Rejected result (status = 'rejected')
 * - Unregistered or merely eligible students
 */
export async function canStudentSeeNextSteps(
  db: Pick<DbPool, 'query'>,
  driveId: string,
  studentId: string,
): Promise<boolean> {
  const res = await db.query<{ allowed: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM drives d
       LEFT JOIN applications a
         ON a.drive_id = d.id AND a.student_id = $2
       LEFT JOIN drive_form_tracking ft
         ON ft.drive_id = d.id AND ft.student_id = $2
       WHERE d.id = $1
         AND d.deleted_at IS NULL
         AND (
           (
             d.registration_type = 'in_portal'
             AND a.status IN ('registered', 'shortlisted', 'selected')
           )
           OR (
             d.registration_type = 'company_form'
             AND COALESCE(ft.form_status::text, '') <> 'rejected'
             AND COALESCE(a.status::text, '') NOT IN ('withdrawn', 'rejected')
             AND (
               ft.form_status IN ('submitted', 'confirmed')
               OR a.status IN ('registered', 'shortlisted', 'selected')
             )
           )
         )
     ) AS allowed`,
    [driveId, studentId],
  );
  return Boolean(res.rows[0]?.allowed);
}

/**
 * Returns every active student user ID allowed to see & be notified about Next steps.
 * Uses the exact same eligibility predicate as canStudentSeeNextSteps().
 */
export async function getNextStepsRecipientIds(
  client: DbClient,
  driveId: string,
): Promise<string[]> {
  const res = await client.query<{ student_id: string }>(
    `SELECT DISTINCT s.user_id::text AS student_id
     FROM drives d
     JOIN student_profiles s ON TRUE
     JOIN users u ON u.id = s.user_id AND u.is_active AND u.deleted_at IS NULL
     LEFT JOIN applications a
       ON a.drive_id = d.id AND a.student_id = s.user_id
     LEFT JOIN drive_form_tracking ft
       ON ft.drive_id = d.id AND ft.student_id = s.user_id
     WHERE d.id = $1
       AND d.deleted_at IS NULL
       AND (
         (
           d.registration_type = 'in_portal'
           AND a.status IN ('registered', 'shortlisted', 'selected')
         )
         OR (
           d.registration_type = 'company_form'
           AND COALESCE(ft.form_status::text, '') <> 'rejected'
           AND COALESCE(a.status::text, '') NOT IN ('withdrawn', 'rejected')
           AND (
             ft.form_status IN ('submitted', 'confirmed')
             OR a.status IN ('registered', 'shortlisted', 'selected')
           )
         )
       )`,
    [driveId],
  );
  return res.rows.map((r) => r.student_id);
}

export async function loadDriveImages(
  db: Pick<DbPool, 'query'>,
  driveId: string,
): Promise<DriveImageView[]> {
  const res = await db.query<{
    id: string;
    file_id: string;
    original_name: string;
  }>(
    `SELECT di.id::text AS id, di.file_id::text AS file_id, sf.original_name
     FROM drive_images di
     JOIN stored_files sf ON sf.id = di.file_id
     WHERE di.drive_id = $1 AND di.deleted_at IS NULL
     ORDER BY di.sort_order ASC, di.id ASC`,
    [driveId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    fileId: r.file_id,
    url: `/api/files/${r.file_id}?inline=1`,
    fileName: r.original_name,
  }));
}

export async function loadDriveNextSteps(
  db: Pick<DbPool, 'query'>,
  driveId: string,
): Promise<NextStepsView | null> {
  const res = await db.query<{
    instructions: string;
    link_url: string | null;
    revision: number;
    posted_at: string;
    updated_at: string;
  }>(
    `SELECT instructions, link_url, revision, posted_at::text AS posted_at, updated_at::text AS updated_at
     FROM drive_next_steps
     WHERE drive_id = $1`,
    [driveId],
  );
  const row = res.rows[0];
  if (!row) return null;

  const imgRes = await db.query<{
    id: string;
    file_id: string;
    original_name: string;
  }>(
    `SELECT nsi.id::text AS id, nsi.file_id::text AS file_id, sf.original_name
     FROM drive_next_step_images nsi
     JOIN stored_files sf ON sf.id = nsi.file_id
     WHERE nsi.drive_id = $1 AND nsi.deleted_at IS NULL
     ORDER BY nsi.sort_order ASC, nsi.id ASC`,
    [driveId],
  );

  return {
    instructions: row.instructions,
    linkUrl: row.link_url,
    revision: row.revision,
    postedAt: row.posted_at,
    updatedAt: row.updated_at,
    images: imgRes.rows.map((r) => ({
      id: r.id,
      fileId: r.file_id,
      url: `/api/files/${r.file_id}?inline=1`,
      fileName: r.original_name,
    })),
  };
}

export async function enqueueNextStepsNotifications(
  client: DbClient,
  params: {
    driveId: string;
    revision: number;
    companyName: string;
    driveTitle: string;
    isUpdate: boolean;
  },
): Promise<number> {
  const recipients = await getNextStepsRecipientIds(client, params.driveId);
  if (recipients.length === 0) return 0;

  const subject = params.isUpdate
    ? `Next steps updated: ${params.companyName} — ${params.driveTitle}`
    : `Next steps posted: ${params.companyName} — ${params.driveTitle}`;
  const message = params.isUpdate
    ? `Next steps have been updated for ${params.companyName} — ${params.driveTitle}. Open the drive details to review them.`
    : `Next steps are now available for ${params.companyName} — ${params.driveTitle}. Open the drive details to view them.`;
  const eventKey = `next_steps:${params.driveId}:v${params.revision}`;

  let notified = 0;
  for (const userId of recipients) {
    const inserted = await enqueueNotification(client, {
      userId,
      driveId: params.driveId,
      subject,
      message,
      eventKey,
    });
    if (inserted) notified += 1;
  }
  return notified;
}

export interface DrivePublishCheckInput {
  status: string;
  description: string | null;
  driveDate: string | null;
  deadline: string | null;
  registrationType: 'in_portal' | 'company_form';
  registrationUrl: string | null;
  companyLink: string | null;
  noLinkProvided: boolean;
}

/**
 * Returns human-readable missing-field messages for publishing a drive.
 * Used both as a hard error on draft->published and as non-blocking warnings
 * when editing an already-published legacy drive.
 */
export function getDrivePublishWarnings(input: DrivePublishCheckInput): string[] {
  const warnings: string[] = [];
  if (!input.driveDate?.trim()) {
    warnings.push('Drive date is required.');
  }
  if (!input.deadline?.trim()) {
    warnings.push('Registration deadline is required.');
  }
  if (
    input.driveDate?.trim() &&
    input.deadline?.trim() &&
    !isDeadlineBeforeDriveDateEndIst(input.deadline, input.driveDate)
  ) {
    warnings.push('Registration deadline must be before the end of the drive date (India time).');
  }
  if (!input.description?.trim()) {
    warnings.push('Company / job description is required.');
  }
  if (input.registrationType === 'company_form') {
    if (!input.registrationUrl?.trim() || !input.registrationUrl.toLowerCase().startsWith('https://')) {
      warnings.push('Company form drives require an https:// registration form link.');
    }
  } else {
    const hasLink =
      Boolean(input.companyLink?.trim()) &&
      input.companyLink!.toLowerCase().startsWith('https://');
    if (!hasLink && !input.noLinkProvided) {
      warnings.push('Add an https:// company link or tick "No link provided".');
    }
  }
  return warnings;
}
