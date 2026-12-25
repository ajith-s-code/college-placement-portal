import { ArrowLeft, Download, Plus, Trash2, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import {
  ErrorBanner,
  LoadingBoard,
  SuccessBanner,
} from '../components/FeedbackStates';
import { StatusFlap, type BoardStatus } from '../components/StatusFlap';
import { ApiError, apiRequest } from '../lib/api';
import { formatDriveDate } from '../lib/time';

interface DriveDetail {
  id: string;
  companyName: string;
  title: string;
  description: string | null;
  location: string | null;
  packageDetails: string | null;
  driveEmail: string | null;
  driveDate: string;
  deadline: string;
  minCgpa: number;
  maxArrears: number | null;
  status: 'draft' | 'published' | 'closed' | 'cancelled';
  departments: Array<{ id: number; code: string; name: string }>;
  batchYears: number[];
  rounds: Array<{ id: string; roundNo: number; name: string; isFinal: boolean }>;
  attachments: Array<{ id: string; fileName: string; fileId: string | null; downloadUrl: string }>;
}

interface ApplicantRow {
  applicationId: string;
  studentId: string;
  name: string;
  email: string;
  registerNo: string;
  departmentCode: string;
  batchYear: number;
  cgpa: number;
  arrears: number;
  status: BoardStatus;
  resumeFileId: string | null;
}

interface EditableRound {
  roundNo: number;
  name: string;
  isFinal: boolean;
}

export function OfficerDriveDetailPage() {
  const { driveId } = useParams<{ driveId: string }>();
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [drive, setDrive] = useState<DriveDetail | null>(null);
  const [applicants, setApplicants] = useState<ApplicantRow[]>([]);
  const [rounds, setRounds] = useState<EditableRound[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [confirmStatus, setConfirmStatus] = useState<'published' | 'closed' | 'cancelled' | null>(
    null,
  );
  const [confirmDeleteAttId, setConfirmDeleteAttId] = useState<string | null>(null);
  const [attFile, setAttFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);

  const loadDrive = useCallback(async (showLoader = true) => {
    if (!driveId) return;
    if (showLoader) setLoading(true);
    setError(null);
    try {
      const [driveRes, appRes] = await Promise.all([
        apiRequest<{ drive: DriveDetail }>(`/api/officer/drives/${driveId}`),
        apiRequest<{ items: ApplicantRow[] }>(`/api/officer/drives/${driveId}/applications?limit=50`),
      ]);
      setDrive(driveRes.drive);
      setRounds(
        driveRes.drive.rounds.map((r) => ({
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

  const handleChangeStatus = async (nextStatus: 'published' | 'closed' | 'cancelled') => {
    if (!drive) return;
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      await apiRequest(`/api/officer/drives/${drive.id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: nextStatus }),
      });
      setConfirmStatus(null);
      await loadDrive(false);
      setSuccess(
        nextStatus === 'published'
          ? 'Drive published. Eligible students notified.'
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

  return (
    <AppShell>
      <div className="space-y-6">
        <Link
          to="/officer"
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
            {/* Header & Status Controls with Confirmation */}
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
                      `Deadline ${formatDriveDate(drive.deadline)}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  <p className="mt-1 text-sm text-ink">
                    <strong>Departments:</strong>{' '}
                    {drive.departments.length > 0
                      ? drive.departments.map((d) => d.code).join(', ')
                      : 'None assigned'}{' '}
                    · <strong>Batches:</strong>{' '}
                    {drive.batchYears.length > 0 ? drive.batchYears.join(', ') : 'None assigned'} ·{' '}
                    <strong>CGPA:</strong> {drive.minCgpa.toFixed(2)}+ ·{' '}
                    <strong>Max arrears:</strong> {drive.maxArrears ?? 'No limit'}
                  </p>
                </div>

                <div className="flex shrink-0 flex-wrap gap-2">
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
                </div>
              </div>

              {confirmStatus && (
                <div className="mt-4 flex flex-col gap-3 border border-amber bg-surface-alt px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm font-semibold text-ink">
                    {confirmStatus === 'published'
                      ? `Publish ${drive.companyName} — ${drive.title}? Eligible students (${drive.departments.map((d) => d.code).join(', ') || 'none'}, batch ${drive.batchYears.join(', ') || 'none'}) will be notified.`
                      : `Change drive status to ${confirmStatus}?`}
                  </p>
                  <div className="flex shrink-0 gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleChangeStatus(confirmStatus)}
                      className="min-h-[38px] rounded-[2px] bg-board px-3.5 py-1.5 text-sm font-semibold text-paper disabled:opacity-60"
                    >
                      {busy ? 'Saving…' : `Confirm ${confirmStatus === 'published' ? 'publish' : confirmStatus}`}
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
                        onClick={() => setRounds((prev) => prev.filter((_, i) => i !== idx))}
                        aria-label={`Remove round ${idx + 1}`}
                        className="inline-flex min-h-[38px] items-center justify-center rounded-[2px] border border-ink bg-paper px-2.5 text-ink hover:bg-rule"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>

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
              </div>
            </section>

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
                          {a.departmentCode} · Batch {a.batchYear} · CGPA {a.cgpa.toFixed(2)} ·{' '}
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
