import { ArrowLeft, Download, ExternalLink, Paperclip } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { ErrorBanner, LoadingBoard, SuccessBanner } from '../components/FeedbackStates';
import { RoundProgressLine, type RoundProgressItem } from '../components/RoundProgressLine';
import { StatusFlap, type BoardStatus } from '../components/StatusFlap';
import { ApiError, apiRequest } from '../lib/api';
import { formatDateTime, formatDriveDate, formatTimeLeft } from '../lib/time';

interface DriveDetail {
  id: string;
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
  isOpen: boolean;
  companyName: string;
  companyWebsite: string | null;
  applicationId: string | null;
  applicationStatus: BoardStatus | null;
  rounds: Array<{ id: string } & RoundProgressItem>;
  attachments: Array<{
    id: string;
    fileName: string;
    fileId: string | null;
    downloadUrl: string;
  }>;
}

export function StudentDriveDetailPage() {
  const { driveId } = useParams<{ driveId: string }>();
  const [drive, setDrive] = useState<DriveDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);

  const loadDrive = useCallback(async (showLoader = false) => {
    if (!driveId) return;
    if (showLoader) setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<{ drive: DriveDetail }>(`/api/student/drives/${driveId}`);
      setDrive(data.drive);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Could not load drive details. Please try again.',
      );
    } finally {
      setLoading(false);
    }
  }, [driveId]);

  useEffect(() => {
    void loadDrive(true);
  }, [loadDrive]);

  const handleRegister = async () => {
    if (!drive) return;
    setFeedback(null);
    setBusy(true);
    try {
      const isRereg = drive.applicationStatus === 'withdrawn';
      await apiRequest(`/api/student/drives/${drive.id}/register`, { method: 'POST' });
      await loadDrive(false);
      setFeedback({
        kind: 'success',
        message: isRereg
          ? `Re-registered for ${drive.companyName}.`
          : `Registered for ${drive.companyName}.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof ApiError ? err.message : 'Registration failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleWithdraw = async () => {
    if (!drive) return;
    setFeedback(null);
    setBusy(true);
    try {
      await apiRequest(`/api/student/drives/${drive.id}/withdraw`, { method: 'POST' });
      setConfirmWithdraw(false);
      await loadDrive(false);
      setFeedback({
        kind: 'success',
        message: `Withdrawn from ${drive.companyName}.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof ApiError ? err.message : 'Withdrawal failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const countdown = drive ? formatTimeLeft(drive.deadline) : null;
  const boardStatus: BoardStatus = drive?.applicationStatus ?? (drive?.isOpen ? 'open' : 'closed');

  return (
    <AppShell>
      <div className="space-y-6">
        <Link
          to="/"
          className="inline-flex min-h-[38px] items-center gap-1.5 text-sm font-semibold text-board hover:text-ink hover:underline underline-offset-2"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to open drives
        </Link>

        {feedback &&
          (feedback.kind === 'success' ? (
            <SuccessBanner message={feedback.message} onDismiss={() => setFeedback(null)} />
          ) : (
            <ErrorBanner message={feedback.message} />
          ))}

        {loading && <LoadingBoard label="Loading drive details…" />}
        {!loading && error && <ErrorBanner message={error} onRetry={() => void loadDrive(true)} />}

        {!loading && !error && drive && countdown && (
          <div className="space-y-6">
            {/* Header Block */}
            <section className="border border-ink bg-paper">
              <div className="flex flex-col gap-4 px-4 py-5 sm:flex-row sm:items-start sm:justify-between sm:px-6">
                <div className="min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <div
                      className={`inline-flex flex-col rounded-[2px] px-3 py-1.5 ${
                        drive.isOpen && countdown.urgent
                          ? 'bg-amber text-ink'
                          : 'border border-rule bg-surface-alt text-ink'
                      }`}
                    >
                      <span className="font-board text-2xl font-extrabold leading-none">
                        {drive.isOpen ? countdown.label : 'Closed'}
                      </span>
                      <span className="mt-0.5 text-xs font-semibold text-ink">
                        {drive.isOpen ? countdown.sublabel : 'Registration closed'}
                      </span>
                    </div>
                    <StatusFlap status={boardStatus} />
                  </div>

                  <div>
                    <p className="text-sm font-semibold text-board">{drive.companyName}</p>
                    <h1 className="mt-0.5 text-3xl font-extrabold leading-tight text-ink sm:text-4xl">
                      {drive.title}
                    </h1>
                  </div>
                </div>

                {drive.isOpen && (
                  <div className="shrink-0 sm:pt-1">
                    {confirmWithdraw ? (
                      <div className="flex flex-col gap-2 border border-red/40 bg-surface-alt p-3">
                        <p className="text-xs font-semibold text-ink">
                          Withdraw from {drive.companyName}?
                        </p>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleWithdraw()}
                            className="min-h-[38px] flex-1 rounded-[2px] bg-red px-3 py-1 text-sm font-semibold text-paper hover:opacity-90 disabled:opacity-60"
                          >
                            {busy ? 'Saving…' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setConfirmWithdraw(false)}
                            className="min-h-[38px] flex-1 rounded-[2px] border border-ink bg-paper px-3 py-1 text-sm font-semibold text-ink hover:bg-surface-alt"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : drive.applicationStatus === null ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRegister()}
                        className="min-h-[44px] w-full rounded-[2px] bg-board px-5 py-2 text-base font-semibold text-paper hover:bg-ink disabled:opacity-60 sm:w-auto sm:min-w-[9rem]"
                      >
                        {busy ? 'Saving…' : 'Register'}
                      </button>
                    ) : drive.applicationStatus === 'withdrawn' ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRegister()}
                        className="min-h-[44px] w-full rounded-[2px] border-2 border-board bg-paper px-5 py-2 text-base font-semibold text-board hover:bg-surface-alt disabled:opacity-60 sm:w-auto sm:min-w-[9rem]"
                      >
                        {busy ? 'Saving…' : 'Re-register'}
                      </button>
                    ) : drive.applicationStatus === 'registered' ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmWithdraw(true)}
                        className="min-h-[44px] w-full rounded-[2px] border-2 border-ink bg-paper px-5 py-2 text-base font-semibold text-ink hover:bg-surface-alt disabled:opacity-60 sm:w-auto sm:min-w-[9rem]"
                      >
                        Withdraw
                      </button>
                    ) : null}
                  </div>
                )}
              </div>

              {/* Key facts row */}
              <dl className="grid grid-cols-1 gap-x-6 gap-y-4 border-t border-rule bg-surface-alt px-4 py-4 sm:grid-cols-2 sm:px-6 lg:grid-cols-5">
                <div>
                  <dt className="text-xs font-semibold text-slate-muted">Location</dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink">
                    {drive.location || 'Not specified'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold text-slate-muted">Package</dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink">
                    {drive.packageDetails || 'Not specified'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold text-slate-muted">Drive date</dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink">
                    {formatDriveDate(drive.driveDate)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold text-slate-muted">Deadline</dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink">
                    {formatDateTime(drive.deadline)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold text-slate-muted">Eligibility</dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink">
                    CGPA {drive.minCgpa.toFixed(2)}+ ·{' '}
                    {drive.maxArrears === null ? 'No arrear limit' : `Max ${drive.maxArrears} arrears`}
                  </dd>
                </div>
              </dl>

              {drive.description && (
                <div className="border-t border-rule px-4 py-4 sm:px-6">
                  <h2 className="text-xl font-bold text-ink">About this drive</h2>
                  <p className="mt-2 whitespace-pre-line text-base leading-relaxed text-ink">
                    {drive.description}
                  </p>
                </div>
              )}

              {(drive.companyWebsite || drive.driveEmail) && (
                <div className="flex flex-wrap gap-x-6 gap-y-2 border-t border-rule px-4 py-3 text-sm sm:px-6">
                  {drive.companyWebsite && (
                    <a
                      href={drive.companyWebsite}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-board hover:underline underline-offset-2"
                    >
                      Company website
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                  )}
                  {drive.driveEmail && (
                    <span className="text-slate-muted">
                      Contact: <span className="font-semibold text-ink">{drive.driveEmail}</span>
                    </span>
                  )}
                </div>
              )}
            </section>

            {/* Round Progress */}
            <section className="border border-ink bg-paper">
              <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-6">
                <h2 className="font-board text-lg font-bold text-paper">Selection rounds</h2>
              </div>
              <div className="px-4 py-5 sm:px-6">
                <RoundProgressLine rounds={drive.rounds} />
              </div>
            </section>

            {/* Attachments */}
            <section className="border border-ink bg-paper">
              <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-6">
                <h2 className="font-board text-lg font-bold text-paper">Attachments</h2>
              </div>
              {drive.attachments.length === 0 ? (
                <p className="px-4 py-5 text-sm text-slate-muted sm:px-6">
                  No attachments have been posted for this drive.
                </p>
              ) : (
                <ul className="divide-y divide-rule">
                  {drive.attachments.map((att) => (
                    <li
                      key={att.id}
                      className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-6"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Paperclip className="h-4 w-4 shrink-0 text-board" aria-hidden="true" />
                        <span className="truncate text-sm font-semibold text-ink">
                          {att.fileName}
                        </span>
                      </div>
                      <a
                        href={att.downloadUrl}
                        download={att.fileName}
                        className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 rounded-[2px] border border-ink bg-paper px-3 py-1.5 text-sm font-semibold text-ink hover:bg-surface-alt"
                      >
                        <Download className="h-4 w-4" aria-hidden="true" />
                        Download
                      </a>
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
