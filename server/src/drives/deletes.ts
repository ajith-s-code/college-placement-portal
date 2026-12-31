import { writeAuditLog } from '../auth/audit.js';
import type { DbPool } from '../db/types.js';
import { AppError } from '../middleware/errorHandler.js';
import { enqueueNotification } from '../notifications/enqueue.js';
import { recalculateApplicationsForDrive } from '../results/engine.js';

export async function softDeleteCompany(
  db: DbPool,
  params: { companyId: string; actorId: string },
): Promise<void> {
  await db.withTransaction(async (client) => {
    const compRes = await client.query<{ id: string; name: string }>(
      'SELECT id::text AS id, name FROM companies WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
      [params.companyId],
    );
    const company = compRes.rows[0];
    if (!company) {
      throw new AppError(404, 'Company not found.');
    }

    const activeDrivesRes = await client.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM drives WHERE company_id = $1 AND deleted_at IS NULL',
      [params.companyId],
    );
    const activeDrives = Number(activeDrivesRes.rows[0]!.count);
    if (activeDrives > 0) {
      throw new AppError(
        409,
        `Cannot delete "${company.name}" while it has ${activeDrives} active drive(s). Delete those drives first.`,
      );
    }

    await client.query('UPDATE companies SET deleted_at = now() WHERE id = $1', [
      params.companyId,
    ]);
    await writeAuditLog(client, {
      actorId: params.actorId,
      action: 'company.deleted',
      details: { companyId: params.companyId, name: company.name },
    });
  });
}

export async function softDeleteDrive(
  db: DbPool,
  params: { driveId: string; actorId: string },
): Promise<{ notifiedStudents: number }> {
  const notifiedStudents = await db.withTransaction(async (client) => {
    const driveRes = await client.query<{
      id: string;
      title: string;
      status: string;
      company_name: string;
    }>(
      `SELECT d.id::text AS id, d.title, d.status::text AS status, c.name AS company_name
       FROM drives d
       JOIN companies c ON c.id = d.company_id
       WHERE d.id = $1 AND d.deleted_at IS NULL
       FOR UPDATE`,
      [params.driveId],
    );
    const drive = driveRes.rows[0];
    if (!drive) {
      throw new AppError(404, 'Drive not found.');
    }

    await client.query('UPDATE drives SET deleted_at = now() WHERE id = $1', [params.driveId]);

    let notified = 0;
    if (drive.status === 'published') {
      const applicantsRes = await client.query<{ student_id: string }>(
        `SELECT student_id::text AS student_id
         FROM applications
         WHERE drive_id = $1 AND status <> 'withdrawn'`,
        [params.driveId],
      );
      for (const app of applicantsRes.rows) {
        const sent = await enqueueNotification(client, {
          userId: app.student_id,
          driveId: params.driveId,
          subject: `Drive removed: ${drive.company_name} — ${drive.title}`,
          message: `The drive ${drive.company_name} — ${drive.title} has been removed by the placement office. Your past application record is preserved for history.`,
          eventKey: `drive_deleted:${params.driveId}`,
        });
        if (sent) notified += 1;
      }
    }

    await writeAuditLog(client, {
      actorId: params.actorId,
      action: 'drive.deleted',
      details: {
        driveId: params.driveId,
        title: drive.title,
        companyName: drive.company_name,
        status: drive.status,
        notifiedStudents: notified,
      },
    });
    return notified;
  });

  return { notifiedStudents };
}

export async function softDeleteRound(
  db: DbPool,
  params: { driveId: string; roundId: string; actorId: string },
): Promise<{ recalculatedCount: number }> {
  return db.withTransaction(async (client) => {
    const roundRes = await client.query<{
      id: string;
      round_no: number;
      name: string;
      is_final: boolean;
    }>(
      `SELECT id::text AS id, round_no, name, is_final
       FROM drive_rounds
       WHERE id = $1 AND drive_id = $2 AND deleted_at IS NULL
       FOR UPDATE`,
      [params.roundId, params.driveId],
    );
    const round = roundRes.rows[0];
    if (!round) {
      throw new AppError(404, 'Round not found for this drive.');
    }

    await client.query('UPDATE drive_rounds SET deleted_at = now() WHERE id = $1', [
      params.roundId,
    ]);
    await client.query(
      'UPDATE round_results SET deleted_at = now() WHERE round_id = $1 AND deleted_at IS NULL',
      [params.roundId],
    );

    const changes = await recalculateApplicationsForDrive(client, {
      driveId: params.driveId,
      reason: `Round ${round.round_no} (${round.name}) was removed.`,
      notifyAllChanged: true,
    });

    await writeAuditLog(client, {
      actorId: params.actorId,
      action: 'drive.round_deleted',
      details: {
        driveId: params.driveId,
        roundId: params.roundId,
        roundNo: round.round_no,
        roundName: round.name,
        wasFinal: round.is_final,
        recalculatedCount: changes.length,
      },
    });

    return { recalculatedCount: changes.length };
  });
}
