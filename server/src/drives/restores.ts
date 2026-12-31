import { writeAuditLog } from '../auth/audit.js';
import type { DbPool } from '../db/types.js';
import { AppError } from '../middleware/errorHandler.js';
import { recalculateApplicationsForDrive } from '../results/engine.js';
import { getPgErrorCode } from '../utils/validation.js';

export async function restoreCompany(
  db: DbPool,
  params: { companyId: string; actorId: string },
): Promise<{ id: string; name: string }> {
  try {
    return await db.withTransaction(async (client) => {
      const compRes = await client.query<{ id: string; name: string }>(
        'SELECT id::text AS id, name FROM companies WHERE id = $1 AND deleted_at IS NOT NULL FOR UPDATE',
        [params.companyId],
      );
      const company = compRes.rows[0];
      if (!company) {
        throw new AppError(404, 'Deleted company not found.');
      }

      const conflict = await client.query(
        'SELECT 1 FROM companies WHERE lower(name) = lower($1) AND deleted_at IS NULL LIMIT 1',
        [company.name],
      );
      if (conflict.rows[0]) {
        throw new AppError(
          409,
          `Cannot restore "${company.name}" because an active company with that name already exists.`,
        );
      }

      await client.query('UPDATE companies SET deleted_at = NULL WHERE id = $1', [
        params.companyId,
      ]);
      await writeAuditLog(client, {
        actorId: params.actorId,
        action: 'company.restored',
        details: { companyId: params.companyId, name: company.name },
      });
      return company;
    });
  } catch (err) {
    if (getPgErrorCode(err) === '23505') {
      throw new AppError(409, 'An active company with that name already exists.');
    }
    throw err;
  }
}

export async function restoreDrive(
  db: DbPool,
  params: { driveId: string; actorId: string },
): Promise<{ id: string; title: string; companyName: string }> {
  return db.withTransaction(async (client) => {
    const driveRes = await client.query<{
      id: string;
      title: string;
      status: string;
      company_name: string;
      company_deleted_at: string | null;
    }>(
      `SELECT d.id::text AS id, d.title, d.status::text AS status,
              c.name AS company_name, c.deleted_at::text AS company_deleted_at
       FROM drives d
       JOIN companies c ON c.id = d.company_id
       WHERE d.id = $1 AND d.deleted_at IS NOT NULL
       FOR UPDATE OF d`,
      [params.driveId],
    );
    const drive = driveRes.rows[0];
    if (!drive) {
      throw new AppError(404, 'Deleted drive not found.');
    }
    if (drive.company_deleted_at !== null) {
      throw new AppError(
        409,
        `Cannot restore "${drive.title}" because its company ("${drive.company_name}") is still deleted. Restore the company first.`,
      );
    }

    // Do NOT enqueue any old drive_published/schedule notifications on restore.
    await client.query('UPDATE drives SET deleted_at = NULL WHERE id = $1', [params.driveId]);
    await writeAuditLog(client, {
      actorId: params.actorId,
      action: 'drive.restored',
      details: {
        driveId: params.driveId,
        title: drive.title,
        companyName: drive.company_name,
        status: drive.status,
      },
    });
    return { id: drive.id, title: drive.title, companyName: drive.company_name };
  });
}

export async function restoreRound(
  db: DbPool,
  params: { driveId: string; roundId: string; actorId: string },
): Promise<{ id: string; roundNo: number; name: string; recalculatedCount: number }> {
  try {
    return await db.withTransaction(async (client) => {
      const roundRes = await client.query<{
        id: string;
        round_no: number;
        name: string;
        is_final: boolean;
        drive_deleted_at: string | null;
        drive_title: string;
      }>(
        `SELECT dr.id::text AS id, dr.round_no, dr.name, dr.is_final,
                d.deleted_at::text AS drive_deleted_at, d.title AS drive_title
         FROM drive_rounds dr
         JOIN drives d ON d.id = dr.drive_id
         WHERE dr.id = $1 AND dr.drive_id = $2 AND dr.deleted_at IS NOT NULL
         FOR UPDATE OF dr`,
        [params.roundId, params.driveId],
      );
      const round = roundRes.rows[0];
      if (!round) {
        throw new AppError(404, 'Deleted round not found for this drive.');
      }
      if (round.drive_deleted_at !== null) {
        throw new AppError(
          409,
          `Cannot restore round "${round.name}" because drive "${round.drive_title}" is still deleted. Restore the drive first.`,
        );
      }

      const activeRoundsRes = await client.query<{
        round_no: number;
        is_final: boolean;
      }>(
        'SELECT round_no, is_final FROM drive_rounds WHERE drive_id = $1 AND deleted_at IS NULL',
        [params.driveId],
      );
      if (activeRoundsRes.rows.some((r) => r.round_no === round.round_no)) {
        throw new AppError(
          409,
          `Cannot restore Round ${round.round_no} (${round.name}) because an active Round ${round.round_no} already exists on this drive.`,
        );
      }
      const existingFinal = activeRoundsRes.rows.find((r) => r.is_final);
      if (round.is_final && existingFinal) {
        throw new AppError(
          409,
          `Cannot restore final round "${round.name}" because Round ${existingFinal.round_no} is already marked final.`,
        );
      }
      const maxOtherRoundNo = activeRoundsRes.rows.reduce(
        (max, r) => (r.round_no > max ? r.round_no : max),
        0,
      );
      if (round.is_final && maxOtherRoundNo > round.round_no) {
        throw new AppError(
          409,
          `Cannot restore final Round ${round.round_no} (${round.name}) because Round ${maxOtherRoundNo} is higher-numbered.`,
        );
      }
      if (existingFinal && round.round_no > existingFinal.round_no) {
        throw new AppError(
          409,
          `Cannot restore Round ${round.round_no} (${round.name}) above the existing final Round ${existingFinal.round_no}.`,
        );
      }

      await client.query('UPDATE drive_rounds SET deleted_at = NULL WHERE id = $1', [
        params.roundId,
      ]);

      // Silently recalculate statuses without sending any old alerts.
      const changes = await recalculateApplicationsForDrive(client, {
        driveId: params.driveId,
        reason: `Round ${round.round_no} (${round.name}) was restored.`,
        suppressNotifications: true,
      });

      await writeAuditLog(client, {
        actorId: params.actorId,
        action: 'drive.round_restored',
        details: {
          driveId: params.driveId,
          roundId: params.roundId,
          roundNo: round.round_no,
          roundName: round.name,
          isFinal: round.is_final,
          recalculatedCount: changes.length,
        },
      });

      return {
        id: round.id,
        roundNo: round.round_no,
        name: round.name,
        recalculatedCount: changes.length,
      };
    });
  } catch (err) {
    const code = getPgErrorCode(err);
    if (code === '23505') {
      throw new AppError(
        409,
        'Round number or final round conflicts with an existing active round on this drive.',
      );
    }
    if (code === 'P0001') {
      throw new AppError(
        409,
        'The final round must be the highest-numbered round for the drive.',
      );
    }
    throw err;
  }
}

export async function restoreRoundResult(
  db: DbPool,
  params: { driveId: string; roundId: string; applicationId: string; actorId: string },
): Promise<{ applicationId: string; roundId: string; outcome: string; status: string }> {
  return db.withTransaction(async (client) => {
    const res = await client.query<{
      outcome: string;
      drive_deleted_at: string | null;
      drive_status: string;
      registration_type: 'in_portal' | 'company_form';
      round_deleted_at: string | null;
      round_no: number;
      round_name: string;
      app_status: string;
      form_status: string | null;
      register_no: string;
    }>(
      `SELECT
         rr.outcome::text AS outcome,
         d.deleted_at::text AS drive_deleted_at,
         d.status::text AS drive_status,
         d.registration_type::text AS registration_type,
         dr.deleted_at::text AS round_deleted_at,
         dr.round_no,
         dr.name AS round_name,
         a.status::text AS app_status,
         ft.form_status::text AS form_status,
         sp.register_no
       FROM round_results rr
       JOIN drives d ON d.id = rr.drive_id
       JOIN drive_rounds dr ON dr.id = rr.round_id
       JOIN applications a ON a.id = rr.application_id
       JOIN student_profiles sp ON sp.user_id = a.student_id
       LEFT JOIN drive_form_tracking ft
         ON ft.drive_id = rr.drive_id AND ft.student_id = a.student_id
       WHERE rr.drive_id = $1
         AND rr.round_id = $2
         AND rr.application_id = $3
         AND rr.deleted_at IS NOT NULL
       FOR UPDATE OF rr`,
      [params.driveId, params.roundId, params.applicationId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError(404, 'Deleted round result not found.');
    }
    if (row.drive_deleted_at !== null) {
      throw new AppError(409, 'Cannot restore result because its drive is still deleted.');
    }
    if (row.drive_status !== 'published' && row.drive_status !== 'closed') {
      throw new AppError(409, 'Results can only be restored for published or closed drives.');
    }
    if (row.round_deleted_at !== null) {
      throw new AppError(
        409,
        `Cannot restore result because Round ${row.round_no} (${row.round_name}) is still deleted. Restore the round first.`,
      );
    }
    if (row.app_status === 'withdrawn') {
      throw new AppError(409, 'Cannot restore result for a withdrawn application.');
    }
    if (
      row.registration_type === 'company_form' &&
      row.form_status !== 'submitted' &&
      row.form_status !== 'confirmed'
    ) {
      throw new AppError(
        409,
        'Cannot restore result unless the student company form status is Submitted or Confirmed.',
      );
    }

    // Rule 6a: earlier active rounds must be cleared first.
    const earlierRes = await client.query<{ round_no: number; name: string; outcome: string | null }>(
      `SELECT dr.round_no, dr.name, rr.outcome::text AS outcome
       FROM drive_rounds dr
       LEFT JOIN round_results rr
         ON rr.round_id = dr.id AND rr.application_id = $2 AND rr.deleted_at IS NULL
       WHERE dr.drive_id = $1 AND dr.deleted_at IS NULL AND dr.round_no < $3
       ORDER BY dr.round_no ASC`,
      [params.driveId, params.applicationId, row.round_no],
    );
    const unclear = earlierRes.rows.filter((r) => r.outcome !== 'cleared');
    if (unclear.length > 0) {
      throw new AppError(
        409,
        `Cannot restore Round ${row.round_no} result before earlier round(s) are cleared: ${unclear.map((r) => `Round ${r.round_no} (${r.name}: ${r.outcome ?? 'no result'})`).join(', ')}.`,
      );
    }

    // Rule 6b: cannot restore non-cleared earlier outcome when later active results exist.
    if (row.outcome !== 'cleared') {
      const laterRes = await client.query<{ round_no: number; name: string }>(
        `SELECT dr.round_no, dr.name
         FROM round_results rr
         JOIN drive_rounds dr ON dr.id = rr.round_id
         WHERE rr.drive_id = $1
           AND rr.application_id = $2
           AND rr.deleted_at IS NULL
           AND dr.deleted_at IS NULL
           AND dr.round_no > $3
         ORDER BY dr.round_no ASC`,
        [params.driveId, params.applicationId, row.round_no],
      );
      if (laterRes.rows.length > 0) {
        throw new AppError(
          409,
          `Cannot restore Round ${row.round_no} as ${row.outcome} while later round result(s) exist (${laterRes.rows.map((r) => `Round ${r.round_no} (${r.name})`).join(', ')}).`,
        );
      }
    }

    await client.query(
      'UPDATE round_results SET deleted_at = NULL WHERE drive_id = $1 AND round_id = $2 AND application_id = $3',
      [params.driveId, params.roundId, params.applicationId],
    );

    // Recalculate status silently without sending old alerts.
    await recalculateApplicationsForDrive(client, {
      driveId: params.driveId,
      applicationIds: [params.applicationId],
      reason: `Round ${row.round_no} result was restored.`,
      suppressNotifications: true,
    });

    const latestRes = await client.query<{ status: string }>(
      'SELECT status::text AS status FROM applications WHERE id = $1',
      [params.applicationId],
    );

    await writeAuditLog(client, {
      actorId: params.actorId,
      action: 'results.restored',
      details: {
        driveId: params.driveId,
        roundId: params.roundId,
        applicationId: params.applicationId,
        registerNo: row.register_no,
        outcome: row.outcome,
      },
    });

    return {
      applicationId: params.applicationId,
      roundId: params.roundId,
      outcome: row.outcome,
      status: latestRes.rows[0]!.status,
    };
  });
}

export async function restorePrepMaterial(
  db: DbPool,
  params: { materialId: string; actorId: string },
): Promise<{ id: string; title: string; deletedCourseCount: number }> {
  return db.withTransaction(async (client) => {
    const matRes = await client.query<{ id: string; title: string }>(
      'SELECT id::text AS id, title FROM prep_materials WHERE id = $1 AND deleted_at IS NOT NULL FOR UPDATE',
      [params.materialId],
    );
    const material = matRes.rows[0];
    if (!material) {
      throw new AppError(404, 'Deleted preparation material not found.');
    }

    const deletedCoursesRes = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM prep_material_departments pmd
       JOIN departments d ON d.id = pmd.department_id
       WHERE pmd.prep_material_id = $1 AND d.deleted_at IS NOT NULL`,
      [params.materialId],
    );
    const deletedCourseCount = Number(deletedCoursesRes.rows[0]!.count);

    await client.query('UPDATE prep_materials SET deleted_at = NULL WHERE id = $1', [
      params.materialId,
    ]);
    await writeAuditLog(client, {
      actorId: params.actorId,
      action: 'prep.restored',
      details: { materialId: params.materialId, title: material.title, deletedCourseCount },
    });

    return { id: material.id, title: material.title, deletedCourseCount };
  });
}

export async function restoreDepartment(
  db: DbPool,
  params: { departmentId: number; actorId: string },
): Promise<{ id: number; name: string; stream: string }> {
  try {
    return await db.withTransaction(async (client) => {
      const deptRes = await client.query<{
        id: number;
        name: string;
        stream: 'aided' | 'unaided';
      }>(
        'SELECT id, name, stream::text AS stream FROM departments WHERE id = $1 AND deleted_at IS NOT NULL FOR UPDATE',
        [params.departmentId],
      );
      const dept = deptRes.rows[0];
      if (!dept) {
        throw new AppError(404, 'Deleted course not found.');
      }

      const conflict = await client.query(
        `SELECT 1 FROM departments
         WHERE deleted_at IS NULL
           AND stream = $2::department_stream
           AND lower(trim(regexp_replace(name, '\\s*\\((Aided|Unaided)\\)\\s*$', '', 'i')))
             = lower(trim(regexp_replace($1, '\\s*\\((Aided|Unaided)\\)\\s*$', '', 'i')))
         LIMIT 1`,
        [dept.name, dept.stream],
      );
      if (conflict.rows[0]) {
        throw new AppError(
          409,
          `Cannot restore "${dept.name}" (${dept.stream}) because an active course with the same name and stream already exists.`,
        );
      }

      await client.query('UPDATE departments SET deleted_at = NULL WHERE id = $1', [
        params.departmentId,
      ]);
      await writeAuditLog(client, {
        actorId: params.actorId,
        action: 'department.restored',
        details: { departmentId: dept.id, name: dept.name, stream: dept.stream },
      });
      return dept;
    });
  } catch (err) {
    if (getPgErrorCode(err) === '23505') {
      throw new AppError(
        409,
        'An active course with the same name and stream already exists.',
      );
    }
    throw err;
  }
}

export async function restoreStaff(
  db: DbPool,
  params: { staffId: string; actorId: string; allowSuperAdmin?: boolean },
): Promise<{ id: string; name: string; email: string; role: string }> {
  const allowedRolesSql =
    params.allowSuperAdmin === false
      ? "('admin', 'coordinator')"
      : "('super_admin', 'admin', 'coordinator')";
  try {
    return await db.withTransaction(async (client) => {
      const staffRes = await client.query<{
        id: string;
        name: string;
        email: string;
        role: 'super_admin' | 'admin' | 'coordinator';
        department_id: number | null;
        dept_deleted_at: string | null;
      }>(
        `SELECT u.id::text AS id, u.name, u.email, u.role::text AS role,
                u.department_id, d.deleted_at::text AS dept_deleted_at
         FROM users u
         LEFT JOIN departments d ON d.id = u.department_id
         WHERE u.id = $1
           AND u.role IN ${allowedRolesSql}
           AND u.deleted_at IS NOT NULL
         FOR UPDATE OF u`,
        [params.staffId],
      );
      const staff = staffRes.rows[0];
      if (!staff) {
        throw new AppError(404, 'Deleted staff account not found.');
      }

      // Recover original email when soft-delete tombstoned it (saved in audit_log).
      let originalEmail = staff.email;
      if (originalEmail.endsWith('@deleted.invalid')) {
        const auditRes = await client.query<{ prev_email: string | null }>(
          `SELECT details->>'previousEmail' AS prev_email
           FROM audit_log
           WHERE action = 'staff.deleted' AND details->>'targetUserId' = $1
           ORDER BY id DESC
           LIMIT 1`,
          [staff.id],
        );
        const recovered = auditRes.rows[0]?.prev_email?.trim();
        if (!recovered) {
          throw new AppError(
            409,
            `Cannot restore "${staff.name}" because their original email could not be recovered.`,
          );
        }
        originalEmail = recovered;
      }

      const emailConflict = await client.query(
        'SELECT 1 FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL AND id <> $2 LIMIT 1',
        [originalEmail, staff.id],
      );
      if (emailConflict.rows[0]) {
        throw new AppError(
          409,
          `Cannot restore "${staff.name}" because the email "${originalEmail}" is now used by an active account.`,
        );
      }

      if (staff.role === 'coordinator' && staff.department_id !== null) {
        if (staff.dept_deleted_at !== null) {
          throw new AppError(
            409,
            `Cannot restore Staff Coordinator "${staff.name}" because their course is still deleted. Restore the course first.`,
          );
        }
        const coordConflict = await client.query(
          `SELECT 1 FROM users
           WHERE role = 'coordinator'
             AND department_id = $1
             AND is_active = TRUE
             AND deleted_at IS NULL
           LIMIT 1`,
          [staff.department_id],
        );
        if (coordConflict.rows[0]) {
          throw new AppError(
            409,
            `Cannot restore Staff Coordinator "${staff.name}" because that course already has an active Staff Coordinator.`,
          );
        }
      }

      // Approved rule: always restore accounts as deactivated (is_active = FALSE).
      await client.query(
        'UPDATE users SET email = $2, deleted_at = NULL, is_active = FALSE WHERE id = $1',
        [params.staffId, originalEmail],
      );

      await writeAuditLog(client, {
        actorId: params.actorId,
        action: 'staff.restored',
        details: {
          staffId: staff.id,
          name: staff.name,
          email: originalEmail,
          role: staff.role,
          restoredAsActive: false,
        },
      });
      return { id: staff.id, name: staff.name, email: originalEmail, role: staff.role };
    });
  } catch (err) {
    if (getPgErrorCode(err) === '23505') {
      throw new AppError(
        409,
        'Cannot restore because the email is already in use or the course already has an active Staff Coordinator.',
      );
    }
    throw err;
  }
}

export async function restoreStudent(
  db: DbPool,
  params: { studentId: string; actorId: string },
): Promise<{ id: string; name: string; email: string; registerNo: string }> {
  try {
    return await db.withTransaction(async (client) => {
      const stuRes = await client.query<{
        id: string;
        name: string;
        email: string;
        register_no: string;
        dept_deleted_at: string | null;
      }>(
        `SELECT u.id::text AS id, u.name, u.email, sp.register_no,
                d.deleted_at::text AS dept_deleted_at
         FROM users u
         JOIN student_profiles sp ON sp.user_id = u.id
         LEFT JOIN departments d ON d.id = u.department_id
         WHERE u.id = $1 AND u.role = 'student' AND u.deleted_at IS NOT NULL
         FOR UPDATE OF u`,
        [params.studentId],
      );
      const stu = stuRes.rows[0];
      if (!stu) {
        throw new AppError(404, 'Deleted student account not found.');
      }

      if (stu.dept_deleted_at !== null) {
        throw new AppError(
          409,
          `Cannot restore "${stu.name}" because their course is still deleted. Restore the course first.`,
        );
      }

      // Recover original email and register_no when soft-delete tombstoned them.
      let originalEmail = stu.email;
      let originalRegNo = stu.register_no;
      if (originalEmail.endsWith('@deleted.invalid') || originalRegNo.startsWith('DELETED-')) {
        const auditRes = await client.query<{
          prev_email: string | null;
          prev_reg: string | null;
        }>(
          `SELECT details->>'previousEmail' AS prev_email,
                  details->>'previousRegisterNo' AS prev_reg
           FROM audit_log
           WHERE action = 'student.deleted' AND details->>'studentId' = $1
           ORDER BY id DESC
           LIMIT 1`,
          [stu.id],
        );
        if (originalEmail.endsWith('@deleted.invalid')) {
          const recoveredEmail = auditRes.rows[0]?.prev_email?.trim();
          if (!recoveredEmail) {
            throw new AppError(
              409,
              `Cannot restore "${stu.name}" because their original email could not be recovered.`,
            );
          }
          originalEmail = recoveredEmail;
        }
        if (originalRegNo.startsWith('DELETED-')) {
          const recoveredReg = auditRes.rows[0]?.prev_reg?.trim();
          if (!recoveredReg) {
            throw new AppError(
              409,
              `Cannot restore "${stu.name}" because their original register number could not be recovered.`,
            );
          }
          originalRegNo = recoveredReg;
        }
      }

      const emailConflict = await client.query(
        'SELECT 1 FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL AND id <> $2 LIMIT 1',
        [originalEmail, stu.id],
      );
      if (emailConflict.rows[0]) {
        throw new AppError(
          409,
          `Cannot restore "${stu.name}" because the email "${originalEmail}" is now used by an active account.`,
        );
      }

      const regConflict = await client.query(
        `SELECT 1
         FROM student_profiles sp
         JOIN users u ON u.id = sp.user_id
         WHERE upper(sp.register_no) = upper($1) AND u.deleted_at IS NULL AND u.id <> $2
         LIMIT 1`,
        [originalRegNo, stu.id],
      );
      if (regConflict.rows[0]) {
        throw new AppError(
          409,
          `Cannot restore "${stu.name}" because register number "${originalRegNo}" is now used by an active student.`,
        );
      }

      // Approved rule: always restore accounts as deactivated (is_active = FALSE).
      await client.query(
        'UPDATE users SET email = $2, deleted_at = NULL, is_active = FALSE WHERE id = $1',
        [params.studentId, originalEmail],
      );
      await client.query(
        'UPDATE student_profiles SET register_no = $2 WHERE user_id = $1',
        [params.studentId, originalRegNo],
      );

      await writeAuditLog(client, {
        actorId: params.actorId,
        action: 'student.restored',
        details: {
          studentId: stu.id,
          name: stu.name,
          email: originalEmail,
          registerNo: originalRegNo,
          restoredAsActive: false,
        },
      });
      return { id: stu.id, name: stu.name, email: originalEmail, registerNo: originalRegNo };
    });
  } catch (err) {
    if (getPgErrorCode(err) === '23505') {
      throw new AppError(
        409,
        'Cannot restore because the email or register number is already used by an active account.',
      );
    }
    throw err;
  }
}
