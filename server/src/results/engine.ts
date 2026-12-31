import { parse } from 'csv-parse/sync';
import { sha256Hex } from '../auth/crypto.js';
import type { DbClient } from '../db/types.js';
import { AppError } from '../middleware/errorHandler.js';
import { enqueueNotification } from '../notifications/enqueue.js';

export type RoundOutcome = 'cleared' | 'not_cleared' | 'absent';
export type ApplicationStatus =
  | 'registered'
  | 'shortlisted'
  | 'selected'
  | 'rejected'
  | 'withdrawn';

const VALID_OUTCOMES = new Set<RoundOutcome>(['cleared', 'not_cleared', 'absent']);

export interface RoundOutcomeItem {
  roundId: string;
  isFinal: boolean;
  outcome: RoundOutcome;
}

/**
 * Deterministic application status precedence:
 * - Never overwrite 'withdrawn'.
 * - Any 'not_cleared' or 'absent' -> 'rejected'.
 * - Else cleared the final round -> 'selected'.
 * - Else cleared any non-final round -> 'shortlisted'.
 * - Else -> 'registered'.
 */
export function computeApplicationStatus(
  currentStatus: ApplicationStatus,
  results: ReadonlyArray<RoundOutcomeItem>,
): ApplicationStatus {
  if (currentStatus === 'withdrawn') {
    return 'withdrawn';
  }
  if (results.some((r) => r.outcome === 'not_cleared' || r.outcome === 'absent')) {
    return 'rejected';
  }
  if (results.some((r) => r.isFinal && r.outcome === 'cleared')) {
    return 'selected';
  }
  if (results.some((r) => r.outcome === 'cleared')) {
    return 'shortlisted';
  }
  return 'registered';
}

function buildResultFingerprint(
  results: ReadonlyArray<RoundOutcomeItem>,
  newStatus: ApplicationStatus,
): string {
  const canonical = [...results]
    .sort((a, b) => a.roundId.localeCompare(b.roundId))
    .map((r) => `${r.roundId}:${r.isFinal ? 'F' : 'N'}:${r.outcome}`)
    .join('|');
  return sha256Hex(`${canonical}=>${newStatus}`).slice(0, 16);
}

export interface RecalculateResultChange {
  applicationId: string;
  studentId: string;
  registerNo: string;
  previousStatus: ApplicationStatus;
  newStatus: ApplicationStatus;
  notified: boolean;
}

export async function recalculateApplicationsForDrive(
  client: DbClient,
  params: {
    driveId: string;
    applicationIds?: string[];
    reason: string;
    notifyAllChanged?: boolean;
    suppressNotifications?: boolean;
  },
): Promise<RecalculateResultChange[]> {
  const driveRes = await client.query<{ title: string; company_name: string }>(
    `SELECT d.title, c.name AS company_name
     FROM drives d
     JOIN companies c ON c.id = d.company_id
     WHERE d.id = $1`,
    [params.driveId],
  );
  const drive = driveRes.rows[0];
  if (!drive) {
    return [];
  }

  const values: unknown[] = [params.driveId];
  let appFilter = '';
  if (params.applicationIds && params.applicationIds.length > 0) {
    values.push(params.applicationIds);
    appFilter = `AND a.id = ANY($${values.length}::bigint[])`;
  }

  const appsRes = await client.query<{
    id: string;
    student_id: string;
    register_no: string;
    status: ApplicationStatus;
  }>(
    `SELECT a.id::text AS id, a.student_id::text AS student_id, sp.register_no, a.status::text AS status
     FROM applications a
     JOIN drives d ON d.id = a.drive_id
     JOIN student_profiles sp ON sp.user_id = a.student_id
     LEFT JOIN drive_form_tracking ft ON ft.drive_id = a.drive_id AND ft.student_id = a.student_id
     WHERE a.drive_id = $1
       AND a.status <> 'withdrawn'
       AND (d.registration_type = 'in_portal' OR ft.form_status IN ('submitted', 'confirmed'))
       ${appFilter}
     ORDER BY a.id ASC`,
    values,
  );

  if (appsRes.rows.length === 0) {
    return [];
  }

  const appIds = appsRes.rows.map((a) => a.id);
  const resultsRes = await client.query<{
    application_id: string;
    round_id: string;
    is_final: boolean;
    outcome: RoundOutcome;
  }>(
    `SELECT
       rr.application_id::text AS application_id,
       rr.round_id::text AS round_id,
       dr.is_final,
       rr.outcome::text AS outcome
     FROM round_results rr
     JOIN drive_rounds dr ON dr.id = rr.round_id
     WHERE rr.drive_id = $1
       AND rr.deleted_at IS NULL
       AND dr.deleted_at IS NULL
       AND rr.application_id = ANY($2::bigint[])
     ORDER BY dr.round_no ASC`,
    [params.driveId, appIds],
  );

  const resultsByApp = new Map<string, RoundOutcomeItem[]>();
  for (const r of resultsRes.rows) {
    const list = resultsByApp.get(r.application_id) ?? [];
    list.push({ roundId: r.round_id, isFinal: r.is_final, outcome: r.outcome });
    resultsByApp.set(r.application_id, list);
  }

  const changes: RecalculateResultChange[] = [];
  for (const app of appsRes.rows) {
    const appResults = resultsByApp.get(app.id) ?? [];
    const nextStatus = computeApplicationStatus(app.status, appResults);
    const statusChanged = nextStatus !== app.status;

    if (statusChanged) {
      await client.query(
        'UPDATE applications SET status = $2::app_status WHERE id = $1',
        [app.id, nextStatus],
      );
    }

    let notified = false;
    if (!params.suppressNotifications && (statusChanged || params.notifyAllChanged)) {
      const fingerprint = buildResultFingerprint(appResults, nextStatus);
      const eventKey = `result_status:${params.driveId}:${app.id}:${fingerprint}`;
      const subject = `Status update: ${drive.company_name} — ${drive.title}`;
      const message = statusChanged
        ? `Your application status for ${drive.company_name} (${drive.title}) changed from ${app.status} to ${nextStatus}. (${params.reason})`
        : `Your round results for ${drive.company_name} (${drive.title}) have been updated. Current status: ${nextStatus}.`;

      notified = await enqueueNotification(client, {
        userId: app.student_id,
        driveId: params.driveId,
        subject,
        message,
        eventKey,
      });
    }

    if (statusChanged) {
      changes.push({
        applicationId: app.id,
        studentId: app.student_id,
        registerNo: app.register_no,
        previousStatus: app.status,
        newStatus: nextStatus,
        notified,
      });
    }
  }

  return changes;
}

export interface ResultMismatch {
  rowNumber: number;
  registerNo: string;
  outcome: string;
  reason: string;
}

export interface ResultPreviewMatch {
  rowNumber: number;
  registerNo: string;
  studentName: string;
  applicationId: string;
  outcome: RoundOutcome;
  previousOutcome: RoundOutcome | null;
  currentStatus: ApplicationStatus;
  projectedStatus: ApplicationStatus;
}

export interface MissingActiveApplicant {
  applicationId: string;
  registerNo: string;
  studentName: string;
  currentStatus: ApplicationStatus;
}

export interface ResultsCsvPreview {
  totalRows: number;
  matchedCount: number;
  mismatchCount: number;
  canConfirm: boolean;
  matches: ResultPreviewMatch[];
  mismatches: ResultMismatch[];
  missingActiveApplicants: MissingActiveApplicant[];
}

export async function previewResultsCsv(
  client: DbClient,
  params: {
    driveId: string;
    roundId: string;
    csvBuffer: Buffer;
    maxRows: number;
  },
): Promise<ResultsCsvPreview> {
  const driveInfoRes = await client.query<{
    registration_type: 'in_portal' | 'company_form';
    status: string;
    deleted_at: string | null;
  }>(
    'SELECT registration_type::text AS registration_type, status::text AS status, deleted_at::text AS deleted_at FROM drives WHERE id = $1',
    [params.driveId],
  );
  const driveInfo = driveInfoRes.rows[0];
  if (!driveInfo || driveInfo.deleted_at !== null) {
    throw new AppError(404, 'Drive not found.');
  }
  if (driveInfo.status !== 'published' && driveInfo.status !== 'closed') {
    throw new AppError(400, 'Results can only be managed for published or closed drives.');
  }
  const isCompanyForm = driveInfo.registration_type === 'company_form';

  const roundRes = await client.query<{ id: string; round_no: number; name: string; is_final: boolean }>(
    'SELECT id::text AS id, round_no, name, is_final FROM drive_rounds WHERE id = $1 AND drive_id = $2 AND deleted_at IS NULL',
    [params.roundId, params.driveId],
  );
  const round = roundRes.rows[0];
  if (!round) {
    throw new AppError(404, 'Round not found for this drive.');
  }

  const allRoundsRes = await client.query<{ id: string; round_no: number; name: string }>(
    'SELECT id::text AS id, round_no, name FROM drive_rounds WHERE drive_id = $1 AND deleted_at IS NULL ORDER BY round_no ASC',
    [params.driveId],
  );
  const earlierRounds = allRoundsRes.rows.filter((r) => r.round_no < round.round_no);
  const laterRounds = allRoundsRes.rows.filter((r) => r.round_no > round.round_no);

  const rawText = params.csvBuffer.toString('utf8').replace(/^\uFEFF/, '');
  let records: Array<Record<string, unknown>>;
  let headers: string[] = [];
  try {
    records = parse(rawText, {
      columns: (cols: string[]) => {
        headers = cols.map((c) => c.trim().toLowerCase());
        return headers;
      },
      skip_empty_lines: true,
      trim: true,
      relax_column_count: false,
    }) as Array<Record<string, unknown>>;
  } catch {
    throw new AppError(400, 'Could not parse results CSV file.');
  }

  for (const required of ['register_no', 'outcome']) {
    if (!headers.includes(required)) {
      throw new AppError(400, `Missing required CSV column: ${required}.`);
    }
  }
  if (records.length === 0) {
    throw new AppError(400, 'Results CSV contains no rows.');
  }
  if (records.length > params.maxRows) {
    throw new AppError(400, `Results CSV exceeds maximum of ${params.maxRows} rows.`);
  }


  const appsRes = await client.query<{
    application_id: string;
    student_id: string;
    student_name: string;
    register_no: string;
    status: ApplicationStatus;
    form_status: string | null;
  }>(
    `SELECT
       a.id::text AS application_id,
       a.student_id::text AS student_id,
       u.name AS student_name,
       upper(sp.register_no) AS register_no,
       a.status::text AS status,
       ft.form_status::text AS form_status
     FROM applications a
     JOIN users u ON u.id = a.student_id
     JOIN student_profiles sp ON sp.user_id = a.student_id
     LEFT JOIN drive_form_tracking ft ON ft.drive_id = a.drive_id AND ft.student_id = a.student_id
     WHERE a.drive_id = $1`,
    [params.driveId],
  );
  const appByReg = new Map(appsRes.rows.map((a) => [a.register_no, a]));

  const existingResultsRes = await client.query<{
    application_id: string;
    round_id: string;
    is_final: boolean;
    outcome: RoundOutcome;
  }>(
    `SELECT
       rr.application_id::text AS application_id,
       rr.round_id::text AS round_id,
       dr.is_final,
       rr.outcome::text AS outcome
     FROM round_results rr
     JOIN drive_rounds dr ON dr.id = rr.round_id
     WHERE rr.drive_id = $1
       AND rr.deleted_at IS NULL
       AND dr.deleted_at IS NULL`,
    [params.driveId],
  );
  const existingByApp = new Map<string, RoundOutcomeItem[]>();
  for (const r of existingResultsRes.rows) {
    const list = existingByApp.get(r.application_id) ?? [];
    list.push({ roundId: r.round_id, isFinal: r.is_final, outcome: r.outcome });
    existingByApp.set(r.application_id, list);
  }

  const seenRegs = new Set<string>();
  const matches: ResultPreviewMatch[] = [];
  const mismatches: ResultMismatch[] = [];
  const coveredAppIds = new Set<string>();

  for (let i = 0; i < records.length; i += 1) {
    const rowNumber = i + 2;
    const regNo = String(records[i]!.register_no ?? '').trim().toUpperCase();
    const rawOutcome = String(records[i]!.outcome ?? '').trim().toLowerCase();

    if (!regNo) {
      mismatches.push({
        rowNumber,
        registerNo: '',
        outcome: rawOutcome,
        reason: 'Missing register_no.',
      });
      continue;
    }

    if (seenRegs.has(regNo)) {
      mismatches.push({
        rowNumber,
        registerNo: regNo,
        outcome: rawOutcome,
        reason: `Duplicate register number "${regNo}" in CSV file.`,
      });
      continue;
    }
    seenRegs.add(regNo);

    if (!VALID_OUTCOMES.has(rawOutcome as RoundOutcome)) {
      mismatches.push({
        rowNumber,
        registerNo: regNo,
        outcome: rawOutcome,
        reason: `Invalid outcome "${rawOutcome}". Use cleared, not_cleared, or absent.`,
      });
      continue;
    }
    const outcome = rawOutcome as RoundOutcome;

    const app = appByReg.get(regNo);
    if (!app) {
      mismatches.push({
        rowNumber,
        registerNo: regNo,
        outcome,
        reason: 'Student is not registered for this drive.',
      });
      continue;
    }

    if (app.status === 'withdrawn') {
      mismatches.push({
        rowNumber,
        registerNo: regNo,
        outcome,
        reason: 'Student has withdrawn from this drive and cannot receive results.',
      });
      continue;
    }

    if (isCompanyForm && app.form_status !== 'submitted' && app.form_status !== 'confirmed') {
      const label =
        app.form_status === 'rejected'
          ? 'rejected'
          : app.form_status === 'link_opened'
            ? 'link opened only'
            : 'not submitted';
      mismatches.push({
        rowNumber,
        registerNo: regNo,
        outcome,
        reason: `Results can only be uploaded for Submitted or Confirmed students (current company form status: ${label}).`,
      });
      continue;
    }

    const currentResults = existingByApp.get(app.application_id) ?? [];

    // Rule 6a: every earlier active round must have outcome 'cleared'.
    const missingOrUnclearEarlier = earlierRounds.filter((er) => {
      const existingEarlier = currentResults.find((r) => r.roundId === er.id);
      return existingEarlier?.outcome !== 'cleared';
    });
    if (missingOrUnclearEarlier.length > 0) {
      const labels = missingOrUnclearEarlier.map((er) => {
        const cur = currentResults.find((r) => r.roundId === er.id)?.outcome;
        return `Round ${er.round_no} (${er.name}: ${cur ?? 'no result'})`;
      });
      mismatches.push({
        rowNumber,
        registerNo: regNo,
        outcome,
        reason: `Earlier round(s) must be cleared first: ${labels.join(', ')}.`,
      });
      continue;
    }

    // Rule 6b: cannot change an earlier round to not_cleared/absent while later-round results exist.
    if (outcome !== 'cleared') {
      const existingLater = laterRounds.filter((lr) =>
        currentResults.some((r) => r.roundId === lr.id),
      );
      if (existingLater.length > 0) {
        const labels = existingLater.map((lr) => `Round ${lr.round_no} (${lr.name})`);
        mismatches.push({
          rowNumber,
          registerNo: regNo,
          outcome,
          reason: `Later round result(s) already exist (${labels.join(', ')}). Delete those later round results before changing Round ${round.round_no} to ${outcome}.`,
        });
        continue;
      }
    }

    coveredAppIds.add(app.application_id);
    const previousEntry = currentResults.find((r) => r.roundId === round.id);
    const mergedResults: RoundOutcomeItem[] = [
      ...currentResults.filter((r) => r.roundId !== round.id),
      { roundId: round.id, isFinal: round.is_final, outcome },
    ];
    const projectedStatus = computeApplicationStatus(app.status, mergedResults);

    matches.push({
      rowNumber,
      registerNo: app.register_no,
      studentName: app.student_name,
      applicationId: app.application_id,
      outcome,
      previousOutcome: previousEntry?.outcome ?? null,
      currentStatus: app.status,
      projectedStatus,
    });
  }

  // Also list applicants still in the process with no result in this file or round yet.
  const missingActiveApplicants: MissingActiveApplicant[] = appsRes.rows
    .filter((a) => {
      if (a.status !== 'registered' && a.status !== 'shortlisted') {
        return false;
      }
      if (isCompanyForm && a.form_status !== 'submitted' && a.form_status !== 'confirmed') {
        return false;
      }
      if (coveredAppIds.has(a.application_id)) {
        return false;
      }
      const existingForThisRound = (existingByApp.get(a.application_id) ?? []).some(
        (r) => r.roundId === round.id,
      );
      return !existingForThisRound;
    })
    .map((a) => ({
      applicationId: a.application_id,
      registerNo: a.register_no,
      studentName: a.student_name,
      currentStatus: a.status,
    }))
    .sort((a, b) => a.registerNo.localeCompare(b.registerNo));

  return {
    totalRows: records.length,
    matchedCount: matches.length,
    mismatchCount: mismatches.length,
    canConfirm: mismatches.length === 0 && matches.length > 0,
    matches,
    mismatches,
    missingActiveApplicants,
  };
}
