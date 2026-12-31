import { AlertTriangle, ArrowLeft, Download, Plus, Trash2, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { AppShell } from '../components/AppShell';
import { CompanyFormOfficerPanel } from '../components/CompanyFormOfficerPanel';
import {
  DepartmentStreamPicker,
  type DepartmentOption,
} from '../components/DepartmentStreamPicker';
import {
  ErrorBanner,
  LoadingBoard,
  SuccessBanner,
} from '../components/FeedbackStates';
import { ImagePickerPreview } from '../components/ImagePickerPreview';
import { StatusFlap, type BoardStatus } from '../components/StatusFlap';
import { ApiError, apiRequest } from '../lib/api';
import { formatCourseStandalone } from '../lib/courses';
import { formatCgpa } from '../lib/format';
import { formatDateTime, formatDriveDate } from '../lib/time';

interface DriveImage {
  id: string;
  fileId: string;
  url: string;
  fileName: string;
}

interface NextStepsData {
  instructions: string;
  linkUrl: string | null;
  revision: number;
  postedAt: string;
  updatedAt: string;
  images: DriveImage[];
}

interface DriveDetail {
  id: string;
  companyName: string;
  title: string;
  description: string | null;
  location: string | null;
  packageDetails: string | null;
  cgpaNote: string | null;
  driveEmail: string | null;
  driveDate: string;
  deadline: string;
  maxArrears: number | null;
  status: 'draft' | 'published' | 'closed' | 'cancelled';
  registrationType: 'in_portal' | 'company_form';
  registrationUrl: string | null;
  companyLink: string | null;
  noLinkProvided: boolean;
  canChangeRegistrationType?: boolean;
  publishWarnings?: string[];
  matchingStudentCount?: number;
  consentedExportCount?: number;
  consentedMissingResumeCount?: number;
  departments: Array<{ id: number; code: string; name: string; stream: 'aided' | 'unaided' }>;
  batchYears: number[];
  rounds: Array<{ id: string; roundNo: number; name: string; isFinal: boolean }>;
  attachments: Array<{ id: string; fileName: string; fileId: string | null; downloadUrl: string }>;
  images?: DriveImage[];
  nextSteps?: NextStepsData | null;
}

interface ApplicantRow {
  applicationId: string;
  studentId: string;
  name: string;
  email: string;
  registerNo: string;
  departmentName: string;
  departmentStream: 'aided' | 'unaided';
  batchYear: number;
  cgpa: number | null;
  arrears: number;
  status: BoardStatus;
  resumeFileId: string | null;
}

interface EditableRound {
  id?: string;
  roundNo: number;
  name: string;
  isFinal: boolean;
}

function toDatetimeLocalValue(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function OfficerDriveDetailPage({
  basePath = '/officer',
  subNav,
}: {
  basePath?: string;
  subNav?: ReactNode;
} = {}) {
  const { driveId } = useParams<{ driveId: string }>();
  const navigate = useNavigate();
  const { config } = useAuth();
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [drive, setDrive] = useState<DriveDetail | null>(null);
  const [allDepartments, setAllDepartments] = useState<DepartmentOption[]>([]);
  const [applicants, setApplicants] = useState<ApplicantRow[]>([]);
  const [rounds, setRounds] = useState<EditableRound[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Edit eligibility & drive details state
  const [showEdit, setShowEdit] = useState(false);
  const [editDeptIds, setEditDeptIds] = useState<number[]>([]);
  const [editBatchesText, setEditBatchesText] = useState('');
  const [editMaxArrears, setEditMaxArrears] = useState('');
  const [editDriveDate, setEditDriveDate] = useState('');
  const [editDeadlineLocal, setEditDeadlineLocal] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editLocation, setEditLocation] = useState('');
  const [editPackage, setEditPackage] = useState('');
  const [editCgpaNote, setEditCgpaNote] = useState('');
  const [editRegType, setEditRegType] = useState<'in_portal' | 'company_form'>('in_portal');
  const [editRegUrl, setEditRegUrl] = useState('');
  const [editCompanyLink, setEditCompanyLink] = useState('');
  const [editNoLink, setEditNoLink] = useState(false);
  const [eligibilityConflicts, setEligibilityConflicts] = useState<
    Array<{
      applicationId: string;
      registerNo: string;
      name: string;
      departmentName: string;
      departmentStream: 'aided' | 'unaided';
      batchYear: number;
      arrears: number;
      reasons: string[];
    }>
  >([]);

  // Optional drive images & Next steps state
  const [newDriveImages, setNewDriveImages] = useState<File[]>([]);
  const [nextStepsText, setNextStepsText] = useState('');
  const [nextStepsLink, setNextStepsLink] = useState('');
  const [notifyNextSteps, setNotifyNextSteps] = useState(true);
  const [newNextStepImages, setNewNextStepImages] = useState<File[]>([]);
  const [confirmDeleteNextSteps, setConfirmDeleteNextSteps] = useState(false);

  const [confirmStatus, setConfirmStatus] = useState<'published' | 'closed' | 'cancelled' | null>(
    null,
  );
  const [confirmDeleteAttId, setConfirmDeleteAttId] = useState<string | null>(null);
  const [confirmDeleteDrive, setConfirmDeleteDrive] = useState(false);
  const [confirmDeleteRound, setConfirmDeleteRound] = useState<EditableRound | null>(null);
  const [attFile, setAttFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);

  const loadDrive = useCallback(async (showLoader = true) => {
    if (!driveId) return;
    if (showLoader) setLoading(true);
    setError(null);
    try {
      const [driveRes, appRes, deptRes] = await Promise.all([
        apiRequest<{ drive: DriveDetail }>(`/api/officer/drives/${driveId}`),
        apiRequest<{ items: ApplicantRow[] }>(`/api/officer/drives/${driveId}/applications?limit=50`),
        apiRequest<{ items: DepartmentOption[] }>('/api/officer/departments'),
      ]);
      const d = driveRes.drive;
      setDrive(d);
      setAllDepartments(deptRes.items);
      setEditDeptIds(d.departments.map((dep) => dep.id));
      setEditBatchesText(d.batchYears.join(', '));
      setEditMaxArrears(d.maxArrears === null ? '' : String(d.maxArrears));
      setEditDriveDate(d.driveDate);
      setEditDeadlineLocal(toDatetimeLocalValue(d.deadline));
      setEditDescription(d.description ?? '');
      setEditLocation(d.location ?? '');
      setEditPackage(d.packageDetails ?? '');
      setEditCgpaNote(d.cgpaNote ?? '');
      setEditRegType(d.registrationType ?? 'in_portal');
      setEditRegUrl(d.registrationUrl ?? '');
      setEditCompanyLink(d.companyLink ?? '');
      setEditNoLink(Boolean(d.noLinkProvided));
      setNextStepsText(d.nextSteps?.instructions ?? '');
      setNextStepsLink(d.nextSteps?.linkUrl ?? '');
      setRounds(
        d.rounds.map((r) => ({
          id: r.id,
          roundNo: r.roundNo,
          name: r.name,
          isFinal: r.isFinal,
        })),
      );
      setApplicants(appRes.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load drive.');
    } finally {
      setLoading(false);
    }
  }, [driveId]);

  useEffect(() => {
    void loadDrive(true);
  }, [loadDrive]);

  const handleSaveEligibility = async (event: FormEvent) => {
    event.preventDefault();
    if (!drive) return;
    setError(null);
    setSuccess(null);
    setEligibilityConflicts([]);

    const parsedBatches = editBatchesText
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 2000 && n <= 2100);

    setBusy(true);
    try {
      const res = await apiRequest<{
        drive: {
          id: string;
          notifiedStudents?: number;
          scheduleNotifiedStudents?: number;
          warnings?: string[];
        };
      }>(`/api/officer/drives/${drive.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          departmentIds: editDeptIds,
          batchYears: parsedBatches,
          maxArrears: editMaxArrears.trim() === '' ? null : Number(editMaxArrears),
          driveDate: editDriveDate || undefined,
          deadline: editDeadlineLocal ? new Date(editDeadlineLocal).toISOString() : undefined,
          description: editDescription.trim() || null,
          location: editLocation.trim() || null,
          packageDetails: editPackage.trim() || null,
          cgpaNote: editCgpaNote.trim() || null,
          registrationType:
            drive.canChangeRegistrationType === false ? undefined : editRegType,
          registrationUrl:
            drive.canChangeRegistrationType === false
              ? undefined
              : editRegType === 'company_form'
                ? editRegUrl.trim()
                : null,
          companyLink:
            editRegType === 'in_portal' && !editNoLink && editCompanyLink.trim()
              ? editCompanyLink.trim()
              : null,
          noLinkProvided: editRegType === 'in_portal' ? editNoLink : false,
        }),
      });
      setShowEdit(false);
      await loadDrive(false);
      const count = res.drive.notifiedStudents ?? 0;
      const schedCount = res.drive.scheduleNotifiedStudents ?? 0;
      const warnCount = res.drive.warnings?.length ?? 0;
      const parts = ['Drive updated.'];
      if (schedCount > 0) {
        parts.push(
          `Notified ${schedCount} registered ${schedCount === 1 ? 'student' : 'students'} of the schedule change.`,
        );
      }
      if (count > 0) {
        parts.push(
          `Notified ${count} newly eligible ${count === 1 ? 'student' : 'students'}.`,
        );
      }
      if (warnCount > 0) {
        parts.push('See warning below for missing publish details.');
      }
      setSuccess(parts.join(' '));
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.code === 'eligibility_conflict' &&
        typeof err.details === 'object' &&
        err.details !== null &&
        'affectedStudents' in err.details &&
        Array.isArray((err.details as { affectedStudents: unknown }).affectedStudents)
      ) {
        setEligibilityConflicts(
          (err.details as { affectedStudents: typeof eligibilityConflicts }).affectedStudents,
        );
      }
      setError(err instanceof ApiError ? err.message : 'Could not update eligibility.');
    } finally {
      setBusy(false);
    }
  };

  const handleChangeStatus = async (nextStatus: 'published' | 'closed' | 'cancelled') => {
    if (!drive) return;
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      const res = await apiRequest<{
        drive: { id: string; status: string; notifiedStudents?: number };
      }>(`/api/officer/drives/${drive.id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: nextStatus }),
      });
      setConfirmStatus(null);
      await loadDrive(false);
      const count = res.drive.notifiedStudents ?? 0;
      setSuccess(
        nextStatus === 'published'
          ? 'Drive published. Eligible students notified.'
          : nextStatus === 'cancelled' && count > 0
            ? `Drive cancelled. ${count} registered ${count === 1 ? 'student' : 'students'} notified.`
            : `Drive marked ${nextStatus}.`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update drive status.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRounds = async (event: FormEvent) => {
    event.preventDefault();
    if (!drive) return;
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      await apiRequest(`/api/officer/drives/${drive.id}/rounds`, {
        method: 'PUT',
        body: JSON.stringify({
          rounds: rounds.map((r, idx) => ({
            roundNo: idx + 1,
            name: r.name.trim(),
            isFinal: r.isFinal,
          })),
        }),
      });
      await loadDrive(false);
      setSuccess('Rounds saved.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save rounds.');
    } finally {
      setBusy(false);
    }
  };

  const handleSetFinal = (idx: number) => {
    setRounds((prev) => prev.map((r, i) => ({ ...r, isFinal: i === idx })));
  };

  const handleUploadAttachment = async (event: FormEvent) => {
    event.preventDefault();
    if (!drive || !attFile) return;
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      const formData = new FormData();
      formData.append('file', attFile);
      await apiRequest(`/api/officer/drives/${drive.id}/attachments`, {
        method: 'POST',
        body: formData,
      });
      setAttFile(null);
      if (fileRef.current) fileRef.current.value = '';
      await loadDrive(false);
      setSuccess('Attachment uploaded.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not upload attachment.');
    } finally {
      setBusy(false);
    }
  };

  const handleUploadDriveImages = async () => {
    if (!drive || newDriveImages.length === 0) return;
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      for (const img of newDriveImages) {
        const formData = new FormData();
        formData.append('file', img);
        await apiRequest(`/api/officer/drives/${drive.id}/images`, {
          method: 'POST',
          body: formData,
        });
      }
      setNewDriveImages([]);
      await loadDrive(false);
      setSuccess('Drive images uploaded.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not upload images.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteDriveImage = async (imageId: string) => {
    if (!drive) return;
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      await apiRequest(`/api/officer/drives/${drive.id}/images/${imageId}`, {
        method: 'DELETE',
      });
      await loadDrive(false);
      setSuccess('Image removed.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove image.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveNextSteps = async (event: FormEvent) => {
    event.preventDefault();
    if (!drive) return;
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ notifiedStudents: number }>(
        `/api/officer/drives/${drive.id}/next-steps`,
        {
          method: 'PUT',
          body: JSON.stringify({
            instructions: nextStepsText.trim(),
            linkUrl: nextStepsLink.trim() || null,
            notifyStudents: notifyNextSteps,
          }),
        },
      );
      if (config.uploadsEnabled && newNextStepImages.length > 0) {
        for (const img of newNextStepImages) {
          const formData = new FormData();
          formData.append('file', img);
          await apiRequest(`/api/officer/drives/${drive.id}/next-steps/images`, {
            method: 'POST',
            body: formData,
          });
        }
        setNewNextStepImages([]);
      }
      await loadDrive(false);
      setSuccess(
        res.notifiedStudents > 0
          ? `Next steps saved. Notified ${res.notifiedStudents} ${res.notifiedStudents === 1 ? 'student' : 'students'}.`
          : 'Next steps saved.',
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save Next steps.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteNextSteps = async () => {
    if (!drive) return;
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      await apiRequest(`/api/officer/drives/${drive.id}/next-steps`, { method: 'DELETE' });
      setConfirmDeleteNextSteps(false);
      setNextStepsText('');
      setNextStepsLink('');
      setNewNextStepImages([]);
      await loadDrive(false);
      setSuccess('Next steps removed.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove Next steps.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteNextStepImage = async (imageId: string) => {
    if (!drive) return;
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      await apiRequest(`/api/officer/drives/${drive.id}/next-steps/images/${imageId}`, {
        method: 'DELETE',
      });
      await loadDrive(false);
      setSuccess('Image removed.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove image.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteDrive = async () => {
    if (!drive) return;
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      await apiRequest(`/api/officer/drives/${drive.id}`, { method: 'DELETE' });
      navigate(basePath, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete drive.');
      setBusy(false);
    }
  };

  const handleDeleteSavedRound = async (round: EditableRound) => {
    if (!drive || !round.id) return;
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      await apiRequest(`/api/officer/drives/${drive.id}/rounds/${round.id}`, {
        method: 'DELETE',
      });
      setConfirmDeleteRound(null);
      await loadDrive(false);
      setSuccess(`Round "${round.name}" deleted and statuses recalculated.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete round.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAttachment = async (attId: string) => {
    if (!drive) return;
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      await apiRequest(`/api/officer/drives/${drive.id}/attachments/${attId}`, {
        method: 'DELETE',
      });
      setConfirmDeleteAttId(null);
      await loadDrive(false);
      setSuccess('Attachment deleted.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete attachment.');
    } finally {
      setBusy(false);
    }
  };

  const deadlinePassed = drive ? new Date(drive.deadline).getTime() < Date.now() : false;
  const noDepts = drive ? drive.departments.length === 0 : false;
  const noBatches = drive ? drive.batchYears.length === 0 : false;
  const zeroMatches = drive?.matchingStudentCount === 0;

  return (
    <AppShell>
      <div className="space-y-6">
        {subNav}

        <Link
          to={basePath}
          className="inline-flex min-h-[38px] items-center gap-1.5 text-sm font-semibold text-board hover:underline underline-offset-2"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to drives
        </Link>

        {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}
        {error && <ErrorBanner message={error} onRetry={() => void loadDrive(true)} />}

        {loading && <LoadingBoard label="Loading drive desk…" />}

        {!loading && drive && (
          <div className="space-y-6">
            {/* Header & Status Controls with Pre-Publish Warning */}
            <section className="border border-ink bg-paper px-4 py-5 sm:px-6">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <p className="text-sm font-semibold text-board">{drive.companyName}</p>
                  <h1 className="mt-0.5 text-3xl font-extrabold leading-tight text-ink sm:text-4xl">
                    {drive.title}
                  </h1>
                  <p className="mt-1 text-sm text-slate-muted">
                    {[
                      drive.location,
                      drive.packageDetails,
                      `Drive ${formatDriveDate(drive.driveDate)}`,
                      `Deadline ${formatDateTime(drive.deadline)}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  <p className="mt-1 text-sm text-ink">
                    <strong>Courses:</strong>{' '}
                    {drive.departments.length > 0
                      ? drive.departments.map((d) => formatCourseStandalone(d)).join(', ')
                      : 'None assigned'}{' '}
                    · <strong>Batches:</strong>{' '}
                    {drive.batchYears.length > 0 ? drive.batchYears.join(', ') : 'None assigned'} ·{' '}
                    <strong>Max arrears:</strong> {drive.maxArrears ?? 'No limit'}
                  </p>
                  {drive.matchingStudentCount !== undefined && (
                    <p className="mt-1 text-sm font-semibold text-ink">
                      Currently eligible students: {drive.matchingStudentCount}
                    </p>
                  )}
                  <p className="mt-1 text-sm text-ink">
                    <strong>Location:</strong> {drive.location || 'Not announced yet'} ·{' '}
                    <strong>Package:</strong> {drive.packageDetails || 'Not announced yet'} ·{' '}
                    <strong>CGPA note (info only):</strong>{' '}
                    {drive.cgpaNote || 'Not announced yet'}
                  </p>
                  <p className="mt-1 text-sm text-ink">
                    <strong>Registration:</strong>{' '}
                    {drive.registrationType === 'company_form' ? 'Company form' : 'In portal'}
                    {drive.registrationType === 'company_form' && drive.registrationUrl && (
                      <>
                        {' '}
                        ·{' '}
                        <a
                          href={drive.registrationUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-semibold text-board underline underline-offset-2"
                        >
                          Open form link
                        </a>
                      </>
                    )}
                    {drive.registrationType === 'in_portal' && drive.companyLink && (
                      <>
                        {' '}
                        ·{' '}
                        <a
                          href={drive.companyLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-semibold text-board underline underline-offset-2"
                        >
                          Company link
                        </a>
                      </>
                    )}
                    {drive.registrationType === 'in_portal' &&
                      !drive.companyLink &&
                      drive.noLinkProvided && (
                        <span className="text-slate-muted"> · No link provided</span>
                      )}
                  </p>
                  {drive.publishWarnings && drive.publishWarnings.length > 0 && (
                    <div
                      role="alert"
                      className="mt-3 border border-ink bg-amber px-3 py-2 text-sm font-semibold text-ink"
                    >
                      {drive.status === 'published'
                        ? 'Missing details (existing drive stays editable): '
                        : 'Required before publishing: '}
                      {drive.publishWarnings.join(' ')}
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setShowEdit((v) => !v)}
                    className="min-h-[42px] rounded-[2px] border border-ink bg-paper px-4 py-2 text-sm font-semibold text-ink hover:bg-surface-alt"
                  >
                    {showEdit ? 'Close edit' : 'Edit eligibility'}
                  </button>
                  {drive.status === 'draft' && (
                    <button
                      type="button"
                      onClick={() => setConfirmStatus('published')}
                      className="min-h-[42px] rounded-[2px] bg-board px-4 py-2 text-sm font-semibold text-paper hover:bg-ink"
                    >
                      Publish drive
                    </button>
                  )}
                  {drive.status === 'published' && (
                    <button
                      type="button"
                      onClick={() => setConfirmStatus('closed')}
                      className="min-h-[42px] rounded-[2px] border border-ink bg-paper px-4 py-2 text-sm font-semibold text-ink hover:bg-surface-alt"
                    >
                      Close drive
                    </button>
                  )}
                  {(drive.status === 'draft' || drive.status === 'published') && (
                    <button
                      type="button"
                      onClick={() => setConfirmStatus('cancelled')}
                      className="min-h-[42px] rounded-[2px] border border-red bg-paper px-4 py-2 text-sm font-semibold text-red hover:bg-surface-alt"
                    >
                      Cancel drive
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmStatus(null);
                      setConfirmDeleteDrive(true);
                    }}
                    className="min-h-[42px] rounded-[2px] border border-red bg-paper px-4 py-2 text-sm font-semibold text-red hover:bg-surface-alt"
                  >
                    Delete drive
                  </button>
                </div>
              </div>

              {confirmDeleteDrive && (
                <div
                  role="alert"
                  className="mt-4 flex flex-col gap-3 border border-red/40 border-l-4 border-l-red bg-surface-alt px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <p className="text-sm text-ink">
                    Delete drive <strong>{drive.companyName} — {drive.title}</strong>? It will be
                    hidden from normal lists, past applications and results remain intact
                    {drive.status === 'published'
                      ? ', and registered students will be notified.'
                      : '.'}
                  </p>
                  <div className="flex shrink-0 gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDeleteDrive()}
                      className="min-h-[38px] rounded-[2px] bg-red px-3.5 py-1.5 text-sm font-semibold text-paper disabled:opacity-60"
                    >
                      {busy ? 'Deleting…' : 'Confirm delete'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteDrive(false)}
                      className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3 py-1.5 text-sm font-semibold text-ink"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {showEdit && (
                <form
                  onSubmit={(e) => void handleSaveEligibility(e)}
                  className="mt-5 space-y-4 border-t border-rule pt-4"
                >
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                    <div>
                      <label htmlFor="edit-batches" className="block text-sm font-semibold text-ink">
                        Batch years (comma-separated)
                      </label>
                      <input
                        id="edit-batches"
                        type="text"
                        value={editBatchesText}
                        onChange={(e) => setEditBatchesText(e.target.value)}
                        className="mt-1 block min-h-[40px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="edit-arrears" className="block text-sm font-semibold text-ink">
                        Max arrears (blank = no limit)
                      </label>
                      <input
                        id="edit-arrears"
                        type="number"
                        min="0"
                        value={editMaxArrears}
                        onChange={(e) => setEditMaxArrears(e.target.value)}
                        className="mt-1 block min-h-[40px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="edit-drive-date" className="block text-sm font-semibold text-ink">
                        Drive date
                      </label>
                      <input
                        id="edit-drive-date"
                        type="date"
                        value={editDriveDate}
                        onChange={(e) => setEditDriveDate(e.target.value)}
                        className="mt-1 block min-h-[40px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="edit-deadline" className="block text-sm font-semibold text-ink">
                        Deadline
                      </label>
                      <input
                        id="edit-deadline"
                        type="datetime-local"
                        value={editDeadlineLocal}
                        onChange={(e) => setEditDeadlineLocal(e.target.value)}
                        className="mt-1 block min-h-[40px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="edit-reg-type" className="block text-sm font-semibold text-ink">
                        Registration type
                      </label>
                      <select
                        id="edit-reg-type"
                        disabled={drive.canChangeRegistrationType === false}
                        value={editRegType}
                        onChange={(e) => setEditRegType(e.target.value as 'in_portal' | 'company_form')}
                        className="mt-1 block min-h-[40px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm disabled:bg-surface-alt disabled:opacity-70"
                      >
                        <option value="in_portal">In portal</option>
                        <option value="company_form">Company form</option>
                      </select>
                      {drive.canChangeRegistrationType === false && (
                        <p className="mt-1 text-xs text-slate-muted">
                          Locked because students have already registered or opened the form.
                        </p>
                      )}
                    </div>
                    {editRegType === 'company_form' ? (
                      <div>
                        <label htmlFor="edit-reg-url" className="block text-sm font-semibold text-ink">
                          Company form link (https://)
                        </label>
                        <input
                          id="edit-reg-url"
                          type="url"
                          required
                          value={editRegUrl}
                          onChange={(e) => setEditRegUrl(e.target.value)}
                          placeholder="https://company.example/apply"
                          className="mt-1 block min-h-[40px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm"
                        />
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <label
                          htmlFor="edit-company-link"
                          className="block text-sm font-semibold text-ink"
                        >
                          Company link (https://)
                        </label>
                        <input
                          id="edit-company-link"
                          type="url"
                          disabled={editNoLink}
                          value={editNoLink ? '' : editCompanyLink}
                          onChange={(e) => setEditCompanyLink(e.target.value)}
                          placeholder="https://company.example/careers"
                          className="mt-1 block min-h-[40px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm disabled:bg-surface-alt disabled:opacity-60"
                        />
                        <label className="inline-flex items-center gap-2 text-sm text-ink">
                          <input
                            type="checkbox"
                            checked={editNoLink}
                            onChange={(e) => setEditNoLink(e.target.checked)}
                          />
                          <span>No link provided</span>
                        </label>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div>
                      <label htmlFor="edit-location" className="block text-sm font-semibold text-ink">
                        Location (optional)
                      </label>
                      <input
                        id="edit-location"
                        type="text"
                        value={editLocation}
                        onChange={(e) => setEditLocation(e.target.value)}
                        className="mt-1 block min-h-[40px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="edit-package" className="block text-sm font-semibold text-ink">
                        Package (optional)
                      </label>
                      <input
                        id="edit-package"
                        type="text"
                        value={editPackage}
                        onChange={(e) => setEditPackage(e.target.value)}
                        className="mt-1 block min-h-[40px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="edit-cgpa-note" className="block text-sm font-semibold text-ink">
                        CGPA note (info only)
                      </label>
                      <input
                        id="edit-cgpa-note"
                        type="text"
                        value={editCgpaNote}
                        onChange={(e) => setEditCgpaNote(e.target.value)}
                        placeholder="Does not block registration"
                        className="mt-1 block min-h-[40px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="edit-description" className="block text-sm font-semibold text-ink">
                      Company / job details (required to publish)
                    </label>
                    <textarea
                      id="edit-description"
                      rows={3}
                      value={editDescription}
                      onChange={(e) => setEditDescription(e.target.value)}
                      className="mt-1 block w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-2 text-sm"
                    />
                  </div>

                  <DepartmentStreamPicker
                    departments={allDepartments}
                    selectedIds={editDeptIds}
                    onChange={setEditDeptIds}
                  />

                  {eligibilityConflicts.length > 0 && (
                    <div
                      role="alert"
                      className="space-y-2 border border-red/50 border-l-4 border-l-red bg-surface-alt px-4 py-3"
                    >
                      <p className="text-sm font-bold text-red">
                        Cannot save: these registered students would become ineligible
                      </p>
                      <div className="overflow-x-auto border border-rule bg-paper">
                        <table className="w-full min-w-[480px] text-left text-xs">
                          <thead className="border-b border-rule bg-surface-alt">
                            <tr>
                              <th className="px-3 py-2 font-semibold text-ink">Register no</th>
                              <th className="px-3 py-2 font-semibold text-ink">Student</th>
                              <th className="px-3 py-2 font-semibold text-ink">Course / Batch / Arrears</th>
                              <th className="px-3 py-2 font-semibold text-ink">Reason</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-rule">
                            {eligibilityConflicts.map((s) => (
                              <tr key={s.applicationId}>
                                <td className="px-3 py-2 font-semibold text-ink">{s.registerNo}</td>
                                <td className="px-3 py-2 text-ink">{s.name}</td>
                                <td className="px-3 py-2 text-ink">
                                  {formatCourseStandalone({
                                    name: s.departmentName,
                                    stream: s.departmentStream,
                                  })}{' '}
                                  · {s.batchYear} · {s.arrears} arrears
                                </td>
                                <td className="px-3 py-2 text-red">{s.reasons.join('; ')}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={busy}
                      className="min-h-[40px] rounded-[2px] bg-board px-4 py-1.5 text-sm font-semibold text-paper disabled:opacity-60"
                    >
                      {busy ? 'Saving…' : 'Save eligibility'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowEdit(false)}
                      className="min-h-[40px] rounded-[2px] border border-ink bg-paper px-3 py-1.5 text-sm font-semibold text-ink"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              {confirmStatus && (
                <div
                  role="alert"
                  className="mt-4 space-y-3 border-2 border-amber bg-surface-alt px-4 py-4"
                >
                  {confirmStatus === 'published' ? (
                    <>
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle
                          className="mt-0.5 h-5 w-5 shrink-0 text-ink"
                          aria-hidden="true"
                        />
                        <div className="space-y-1.5 text-sm text-ink">
                          <p className="font-bold">
                            Check who will see {drive.companyName} — {drive.title} before
                            publishing:
                          </p>
                          <p>
                            Only students in{' '}
                            <strong>
                              {noDepts
                                ? 'no courses'
                                : drive.departments.map((d) => formatCourseStandalone(d)).join(', ')}
                            </strong>
                            , batch{' '}
                            <strong>{noBatches ? 'none' : drive.batchYears.join(', ')}</strong>,
                            and max arrears{' '}
                            <strong>{drive.maxArrears ?? 'no limit'}</strong> will see this drive
                            and be notified. Students in other departments will not see it.
                          </p>
                          {drive.matchingStudentCount !== undefined && (
                            <p className="font-semibold">
                              Matching active students: {drive.matchingStudentCount}
                            </p>
                          )}
                          {(noDepts || noBatches || deadlinePassed || zeroMatches) && (
                            <p className="font-bold text-red">
                              Warning:{' '}
                              {[
                                noDepts ? 'No departments are selected.' : null,
                                noBatches ? 'No batch years are selected.' : null,
                                deadlinePassed ? 'The deadline has already passed.' : null,
                                zeroMatches ? '0 active students currently match these rules.' : null,
                              ]
                                .filter(Boolean)
                                .join(' ')}
                            </p>
                          )}
                        </div>
                      </div>
                    </>
                  ) : (
                    <p className="text-sm font-semibold text-ink">
                      {confirmStatus === 'cancelled' && drive.status === 'published'
                        ? 'Cancel this published drive? Registered students will be notified.'
                        : `Change drive status to ${confirmStatus}?`}
                    </p>
                  )}

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleChangeStatus(confirmStatus)}
                      className="min-h-[38px] rounded-[2px] bg-board px-3.5 py-1.5 text-sm font-semibold text-paper disabled:opacity-60"
                    >
                      {busy
                        ? 'Saving…'
                        : `Confirm ${confirmStatus === 'published' ? 'publish' : confirmStatus}`}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmStatus(null)}
                      className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3 py-1.5 text-sm font-semibold text-ink"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* Rounds Editor */}
            <section className="border border-ink bg-paper">
              <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-6">
                <h2 className="font-board text-lg font-bold text-paper">Selection rounds</h2>
              </div>
              <form onSubmit={(e) => void handleSaveRounds(e)} className="space-y-4 px-4 py-5 sm:px-6">
                <p className="text-sm text-slate-muted">
                  Only the last (highest-numbered) round may be marked Final. Changing the final
                  round recalculates student statuses automatically.
                </p>

                <ul className="space-y-2">
                  {rounds.map((round, idx) => (
                    <li
                      key={idx}
                      className="flex flex-col gap-2 border border-rule bg-surface-alt p-3 sm:flex-row sm:items-center"
                    >
                      <span className="font-board w-16 text-sm font-bold text-ink">
                        Round {idx + 1}
                      </span>
                      <input
                        type="text"
                        required
                        aria-label={`Round ${idx + 1} name`}
                        value={round.name}
                        onChange={(e) =>
                          setRounds((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r)),
                          )
                        }
                        className="min-h-[40px] flex-1 rounded-[2px] border border-ink/40 bg-paper px-3 py-1 text-sm text-ink"
                      />
                      <label className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink">
                        <input
                          type="checkbox"
                          checked={round.isFinal}
                          onChange={(e) =>
                            e.target.checked
                              ? handleSetFinal(idx)
                              : setRounds((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, isFinal: false } : r)),
                                )
                          }
                        />
                        Final round
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          round.id
                            ? setConfirmDeleteRound(round)
                            : setRounds((prev) => prev.filter((_, i) => i !== idx))
                        }
                        aria-label={`Remove round ${idx + 1}`}
                        className="inline-flex min-h-[38px] items-center justify-center rounded-[2px] border border-ink bg-paper px-2.5 text-ink hover:bg-rule"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>

                {confirmDeleteRound && (
                  <div
                    role="alert"
                    className="flex flex-col gap-3 border border-red/40 border-l-4 border-l-red bg-surface-alt px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <p className="text-sm text-ink">
                      Delete <strong>Round {confirmDeleteRound.roundNo}: {confirmDeleteRound.name}</strong>?
                      Its results will be hidden and student statuses recalculated.
                    </p>
                    <div className="flex shrink-0 gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDeleteSavedRound(confirmDeleteRound)}
                        className="min-h-[36px] rounded-[2px] bg-red px-3 py-1 text-xs font-semibold text-paper disabled:opacity-60"
                      >
                        Confirm delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteRound(null)}
                        className="min-h-[36px] rounded-[2px] border border-ink bg-paper px-3 py-1 text-xs font-semibold text-ink"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setRounds((prev) => [
                        ...prev,
                        { roundNo: prev.length + 1, name: '', isFinal: false },
                      ])
                    }
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[2px] border border-ink bg-paper px-3 py-1.5 text-sm font-semibold text-ink hover:bg-surface-alt"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    Add round
                  </button>
                  <button
                    type="submit"
                    disabled={busy || rounds.length === 0}
                    className="min-h-[40px] rounded-[2px] bg-board px-4 py-1.5 text-sm font-semibold text-paper hover:bg-ink disabled:opacity-60"
                  >
                    Save rounds
                  </button>
                </div>
              </form>
            </section>

            {/* Optional Drive Images */}
            <section className="border border-ink bg-paper">
              <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-6">
                <h2 className="font-board text-lg font-bold text-paper">Drive images</h2>
              </div>
              <div className="space-y-4 px-4 py-5 sm:px-6">
                {(drive.images ?? []).length > 0 && (
                  <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {(drive.images ?? []).map((img) => (
                      <li key={img.id} className="border border-rule bg-paper p-2">
                        <img
                          src={img.url}
                          alt={img.fileName}
                          className="h-32 w-full bg-surface-alt object-contain"
                        />
                        <div className="mt-2 flex items-center justify-between gap-2">
                          <span className="truncate text-xs text-slate-muted">{img.fileName}</span>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDeleteDriveImage(img.id)}
                            className="min-h-[30px] shrink-0 rounded-[2px] border border-red px-2 text-xs font-semibold text-red"
                          >
                            Remove
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                <ImagePickerPreview
                  id="detail-drive-images"
                  label="Add drive images"
                  files={newDriveImages}
                  maxFiles={5}
                  existingCount={(drive.images ?? []).length}
                  uploadsEnabled={config.uploadsEnabled}
                  onChange={setNewDriveImages}
                  disabled={busy}
                />

                {config.uploadsEnabled && newDriveImages.length > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleUploadDriveImages()}
                    className="min-h-[40px] rounded-[2px] bg-board px-4 py-1.5 text-sm font-semibold text-paper disabled:opacity-60"
                  >
                    {busy ? 'Uploading…' : `Upload ${newDriveImages.length} ${newDriveImages.length === 1 ? 'image' : 'images'}`}
                  </button>
                )}
              </div>
            </section>

            {/* Next steps (registered / submitted / confirmed students & staff only) */}
            <section className="border border-ink bg-paper">
              <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-6">
                <h2 className="font-board text-lg font-bold text-paper">Next steps</h2>
              </div>
              <form
                onSubmit={(e) => void handleSaveNextSteps(e)}
                className="space-y-4 px-4 py-5 sm:px-6"
              >
                <p className="text-sm text-slate-muted">
                  Visible only to active registered students (and submitted/confirmed company-form
                  students), plus staff allowed to view this drive. Never shown to rejected or
                  withdrawn students.
                </p>

                <div>
                  <label htmlFor="next-steps-text" className="block text-sm font-semibold text-ink">
                    Instructions
                  </label>
                  <textarea
                    id="next-steps-text"
                    rows={4}
                    required
                    value={nextStepsText}
                    onChange={(e) => setNextStepsText(e.target.value)}
                    placeholder="Join the briefing group, carry your college ID, or report to Auditorium..."
                    className="mt-1 block w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-2 text-sm text-ink"
                  />
                </div>

                <div>
                  <label htmlFor="next-steps-link" className="block text-sm font-semibold text-ink">
                    Link (optional, https:// only)
                  </label>
                  <input
                    id="next-steps-link"
                    type="url"
                    value={nextStepsLink}
                    onChange={(e) => setNextStepsLink(e.target.value)}
                    placeholder="https://example.edu/next-step"
                    className="mt-1 block min-h-[40px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm text-ink"
                  />
                </div>

                {drive.nextSteps && drive.nextSteps.images.length > 0 && (
                  <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {drive.nextSteps.images.map((img) => (
                      <li key={img.id} className="border border-rule bg-paper p-2">
                        <img
                          src={img.url}
                          alt={img.fileName}
                          className="h-32 w-full bg-surface-alt object-contain"
                        />
                        <div className="mt-2 flex items-center justify-between gap-2">
                          <span className="truncate text-xs text-slate-muted">{img.fileName}</span>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDeleteNextStepImage(img.id)}
                            className="min-h-[30px] shrink-0 rounded-[2px] border border-red px-2 text-xs font-semibold text-red"
                          >
                            Remove
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                <ImagePickerPreview
                  id="next-steps-images"
                  label="Next steps images (such as a QR code)"
                  files={newNextStepImages}
                  maxFiles={3}
                  existingCount={drive.nextSteps?.images.length ?? 0}
                  uploadsEnabled={config.uploadsEnabled}
                  onChange={setNewNextStepImages}
                  disabled={busy}
                />

                <label className="flex items-center gap-2 text-sm font-semibold text-ink">
                  <input
                    type="checkbox"
                    checked={notifyNextSteps}
                    onChange={(e) => setNotifyNextSteps(e.target.checked)}
                  />
                  <span>Notify registered students</span>
                </label>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="submit"
                    disabled={busy || !nextStepsText.trim()}
                    className="min-h-[42px] rounded-[2px] bg-board px-4 py-2 text-sm font-semibold text-paper disabled:opacity-60"
                  >
                    {busy ? 'Saving…' : drive.nextSteps ? 'Update Next steps' : 'Post Next steps'}
                  </button>
                  {drive.nextSteps && !confirmDeleteNextSteps && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmDeleteNextSteps(true)}
                      className="min-h-[42px] rounded-[2px] border border-red bg-paper px-4 py-2 text-sm font-semibold text-red"
                    >
                      Remove Next steps
                    </button>
                  )}
                  {confirmDeleteNextSteps && (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDeleteNextSteps()}
                        className="min-h-[42px] rounded-[2px] bg-red px-4 py-2 text-sm font-semibold text-paper"
                      >
                        Confirm remove
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteNextSteps(false)}
                        className="min-h-[42px] rounded-[2px] border border-ink bg-paper px-4 py-2 text-sm font-semibold text-ink"
                      >
                        Cancel
                      </button>
                    </>
                  )}
                </div>
              </form>
            </section>

            {/* Attachments */}
            <section className="border border-ink bg-paper">
              <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-6">
                <h2 className="font-board text-lg font-bold text-paper">Attachments</h2>
              </div>
              <div className="space-y-4 px-4 py-5 sm:px-6">
                {drive.attachments.length === 0 ? (
                  <p className="text-sm text-slate-muted">No attachments uploaded yet.</p>
                ) : (
                  <ul className="divide-y divide-rule border border-rule">
                    {drive.attachments.map((att) => (
                      <li
                        key={att.id}
                        className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <span className="truncate text-sm font-semibold text-ink">
                          {att.fileName}
                        </span>
                        <div className="flex gap-2">
                          <a
                            href={att.downloadUrl}
                            download={att.fileName}
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-[2px] border border-ink bg-paper px-2.5 text-xs font-semibold text-ink"
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            Download
                          </a>
                          {confirmDeleteAttId === att.id ? (
                            <>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleDeleteAttachment(att.id)}
                                className="min-h-[36px] rounded-[2px] bg-red px-2.5 text-xs font-semibold text-paper"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteAttId(null)}
                                className="min-h-[36px] rounded-[2px] border border-ink bg-paper px-2.5 text-xs font-semibold text-ink"
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteAttId(att.id)}
                              className="min-h-[36px] rounded-[2px] border border-red bg-paper px-2.5 text-xs font-semibold text-red"
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                {!config.uploadsEnabled ? (
                  <p className="border border-rule bg-surface-alt px-3 py-2 text-sm text-slate-muted">
                    Attachment uploads are disabled in this demo.
                  </p>
                ) : (
                  <form
                    onSubmit={(e) => void handleUploadAttachment(e)}
                    className="flex flex-col gap-3 sm:flex-row sm:items-end"
                  >
                    <div className="flex-1">
                      <label htmlFor="att-file" className="block text-sm font-semibold text-ink">
                        Upload attachment (PDF, PNG, JPEG, DOCX, XLSX)
                      </label>
                      <input
                        ref={fileRef}
                        id="att-file"
                        type="file"
                        accept=".pdf,.png,.jpg,.jpeg,.docx,.xlsx"
                        onChange={(e) => setAttFile(e.target.files?.[0] ?? null)}
                        className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy || !attFile}
                      className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-[2px] bg-board px-4 py-2 text-sm font-semibold text-paper disabled:opacity-60"
                    >
                      <Upload className="h-4 w-4" aria-hidden="true" />
                      Upload
                    </button>
                  </form>
                )}
              </div>
            </section>

            {/* Export for company (consenting students only) */}
            <section className="border border-ink bg-paper">
              <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-6">
                <h2 className="font-board text-lg font-bold text-paper">Export for company</h2>
              </div>
              <div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                <div className="space-y-1 text-sm text-ink">
                  <p>
                    Includes only registered students who agreed to share their details (
                    <strong>{drive.consentedExportCount ?? 0}</strong> consenting). CSV protects
                    against spreadsheet formula injection.
                  </p>
                  {(drive.consentedMissingResumeCount ?? 0) > 0 && (
                    <p
                      role="alert"
                      className="inline-flex items-center gap-1.5 rounded-[2px] bg-amber px-2.5 py-1 text-xs font-bold text-ink"
                    >
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      {drive.consentedMissingResumeCount}{' '}
                      {drive.consentedMissingResumeCount === 1
                        ? 'student has no resume uploaded'
                        : 'students have no resume uploaded'}{' '}
                      and will be left out of the ZIP.
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  <a
                    href={`/api/officer/drives/${drive.id}/export/students.csv`}
                    download
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[2px] border border-ink bg-paper px-3.5 py-1.5 text-sm font-semibold text-ink hover:bg-surface-alt"
                  >
                    <Download className="h-4 w-4" aria-hidden="true" />
                    Download CSV
                  </a>
                  <a
                    href={`/api/officer/drives/${drive.id}/export/resumes.zip`}
                    download
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[2px] bg-board px-3.5 py-1.5 text-sm font-semibold text-paper hover:bg-ink"
                  >
                    <Download className="h-4 w-4" aria-hidden="true" />
                    Download resumes (ZIP)
                  </a>
                </div>
              </div>
            </section>

            {drive.registrationType === 'company_form' && (
              <CompanyFormOfficerPanel
                driveId={drive.id}
                onChanged={() => void loadDrive(false)}
              />
            )}

            {/* Applicants */}
            <section className="border border-ink bg-paper">
              <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-6">
                <h2 className="font-board text-lg font-bold text-paper">Applicants</h2>
              </div>
              {applicants.length === 0 ? (
                <p className="px-4 py-5 text-sm text-slate-muted sm:px-6">
                  No students have applied to this drive yet.
                </p>
              ) : (
                <ul className="divide-y divide-rule">
                  {applicants.map((a) => (
                    <li
                      key={a.applicationId}
                      className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-6"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-ink">
                          {a.registerNo} · {a.name}
                        </p>
                        <p className="text-xs text-slate-muted">
                          {formatCourseStandalone({ name: a.departmentName, stream: a.departmentStream })}{' '}
                          · Batch {a.batchYear} · CGPA {formatCgpa(a.cgpa)} ·{' '}
                          {a.arrears} arrears
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusFlap status={a.status} />
                        {a.resumeFileId && (
                          <a
                            href={`/api/files/${a.resumeFileId}`}
                            download
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-[2px] border border-ink bg-paper px-2.5 text-xs font-semibold text-ink"
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            Resume
                          </a>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
      </div>
    </AppShell>
  );
}
