import { ArrowLeft, Download, ExternalLink, Paperclip, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { AppShell } from '../components/AppShell';
import { ErrorBanner, LoadingBoard, SuccessBanner } from '../components/FeedbackStates';
import { RoundProgressLine, type RoundProgressItem } from '../components/RoundProgressLine';
import { StatusFlap, type BoardStatus } from '../components/StatusFlap';
import { ApiError, apiRequest } from '../lib/api';
import {
  FORM_STATUS_LABELS,
  formStatusBadgeClass,
  type CompanyFormStatus,
} from '../lib/formStatus';
import { formatDateTime, formatDriveDate, formatTimeLeft } from '../lib/time';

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
  title: string;
  description: string | null;
  location: string | null;
  packageDetails: string | null;
  cgpaNote?: string | null;
  driveEmail: string | null;
  driveDate: string;
  deadline: string;
  maxArrears: number | null;
  status: 'draft' | 'published' | 'closed' | 'cancelled';
  registrationType: 'in_portal' | 'company_form';
  registrationUrl: string | null;
  companyLink?: string | null;
  noLinkProvided?: boolean;
  isOpen: boolean;
  companyName: string;
  companyWebsite: string | null;
  applicationId: string | null;
  applicationStatus: BoardStatus | null;
  shareConsent: boolean;
  formStatus: CompanyFormStatus;
  formProofFileId: string | null;
  formRejectionReason: string | null;
  formSubmittedAt: string | null;
  formReviewedAt: string | null;
  canResubmit: boolean;
  resubmitDeadline: string | null;
  rounds: Array<{ id: string } & RoundProgressItem>;
  attachments: Array<{
    id: string;
    fileName: string;
    fileId: string | null;
    downloadUrl: string;
  }>;
  images?: DriveImage[];
  nextSteps?: NextStepsData | null;
}

export function StudentDriveDetailPage() {
  const { driveId } = useParams<{ driveId: string }>();
  const { config } = useAuth();
  const proofInputRef = useRef<HTMLInputElement | null>(null);
  const [drive, setDrive] = useState<DriveDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const [shareConsent, setShareConsent] = useState(false);
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [showReplaceProof, setShowReplaceProof] = useState(false);

  const loadDrive = useCallback(async (showLoader = false) => {
    if (!driveId) return;
    if (showLoader) setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<{ drive: DriveDetail }>(`/api/student/drives/${driveId}`);
      setDrive(data.drive);
      setShareConsent(Boolean(data.drive.shareConsent));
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
      await apiRequest(`/api/student/drives/${drive.id}/register`, {
        method: 'POST',
        body: JSON.stringify({ shareConsent }),
      });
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

  const handleOpenCompanyForm = async () => {
    if (!drive?.registrationUrl) return;
    setFeedback(null);
    // Open the external link immediately so popup blockers don't suppress it.
    window.open(drive.registrationUrl, '_blank', 'noopener,noreferrer');
    try {
      await apiRequest(`/api/student/drives/${drive.id}/form-opened`, { method: 'POST' });
      await loadDrive(false);
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof ApiError ? err.message : 'Could not record link open.',
      });
    }
  };

  const handleSubmitProof = async (event: FormEvent) => {
    event.preventDefault();
    if (!drive) return;
    if (!proofFile) {
      setFeedback({ kind: 'error', message: 'Upload a PNG, JPG, or PDF screenshot first.' });
      return;
    }
    setFeedback(null);
    setBusy(true);
    try {
      const formData = new FormData();
      formData.append('file', proofFile);
      formData.append('shareConsent', String(shareConsent));
      await apiRequest(`/api/student/drives/${drive.id}/form-submitted`, {
        method: 'POST',
        body: formData,
      });
      setProofFile(null);
      setShowReplaceProof(false);
      if (proofInputRef.current) proofInputRef.current.value = '';
      await loadDrive(false);
      setFeedback({
        kind: 'success',
        message: 'Submission saved. Status is now Submitted (not verified).',
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof ApiError ? err.message : 'Could not submit proof.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleConsent = async (checked: boolean) => {
    setShareConsent(checked);
    if (!drive) return;
    const hasActive =
      drive.registrationType === 'company_form'
        ? drive.formStatus === 'submitted' || drive.formStatus === 'confirmed'
        : drive.applicationStatus !== null && drive.applicationStatus !== 'withdrawn';
    if (!hasActive) return;

    try {
      await apiRequest(`/api/student/drives/${drive.id}/consent`, {
        method: 'PATCH',
        body: JSON.stringify({ shareConsent: checked }),
      });
      setFeedback({
        kind: 'success',
        message: checked
          ? 'Sharing preference saved: included in company exports.'
          : 'Sharing preference saved: excluded from company exports.',
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof ApiError ? err.message : 'Could not update sharing preference.',
      });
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
  const isCompanyForm = drive?.registrationType === 'company_form';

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
                    {isCompanyForm ? (
                      <span
                        className={`rounded-[2px] px-2.5 py-1 text-xs font-semibold ${formStatusBadgeClass(drive.formStatus)}`}
                      >
                        {FORM_STATUS_LABELS[drive.formStatus]}
                      </span>
                    ) : (
                      <StatusFlap status={boardStatus} />
                    )}
                    {isCompanyForm && (
                      <span className="rounded-[2px] border border-board px-2 py-0.5 text-xs font-semibold text-board">
                        Company form
                      </span>
                    )}
                  </div>

                  <div>
                    <p className="text-sm font-semibold text-board">{drive.companyName}</p>
                    <h1 className="mt-0.5 text-3xl font-extrabold leading-tight text-ink sm:text-4xl">
                      {drive.title}
                    </h1>
                  </div>
                </div>

                {/* Primary actions for In-portal drives (and Withdraw for Company form) */}
                {drive.isOpen && (
                  <div className="shrink-0 sm:pt-1">
                    {confirmWithdraw ? (
                      <div className="flex max-w-xs flex-col gap-2 border border-red/40 bg-surface-alt p-3">
                        <p className="text-xs font-semibold text-ink">
                          Withdraw from {drive.companyName}?
                        </p>
                        {isCompanyForm && (
                          <p className="text-xs text-red">
                            Withdrawing in the portal does not cancel a submission already sent to
                            the company.
                          </p>
                        )}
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
                    ) : !isCompanyForm && drive.applicationStatus === null ? (
                      <div className="space-y-2">
                        <label className="flex max-w-xs items-start gap-2 text-xs text-ink">
                          <input
                            type="checkbox"
                            checked={shareConsent}
                            onChange={(e) => setShareConsent(e.target.checked)}
                            className="mt-0.5"
                          />
                          <span>Agree to share my details and resume with {drive.companyName}</span>
                        </label>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRegister()}
                          className="min-h-[44px] w-full rounded-[2px] bg-board px-5 py-2 text-base font-semibold text-paper hover:bg-ink disabled:opacity-60 sm:w-auto sm:min-w-[9rem]"
                        >
                          {busy ? 'Saving…' : 'Register'}
                        </button>
                      </div>
                    ) : !isCompanyForm && drive.applicationStatus === 'withdrawn' ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRegister()}
                        className="min-h-[44px] w-full rounded-[2px] border-2 border-board bg-paper px-5 py-2 text-base font-semibold text-board hover:bg-surface-alt disabled:opacity-60 sm:w-auto sm:min-w-[9rem]"
                      >
                        {busy ? 'Saving…' : 'Re-register'}
                      </button>
                    ) : drive.applicationStatus === 'registered' &&
                      (!isCompanyForm || drive.formStatus === 'submitted' || drive.formStatus === 'confirmed') ? (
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

              {/* Company form two-step flow */}
              {isCompanyForm && (
                <div className="space-y-4 border-t border-ink bg-surface-alt px-4 py-5 sm:px-6">
                  <div className="space-y-1">
                    <h2 className="font-board text-lg font-bold text-ink">
                      Company registration form
                    </h2>
                    <p className="text-sm text-slate-muted">
                      Opening the company link does not count as registering. After submitting on
                      the company site, upload a screenshot (PNG, JPG, or PDF) below.
                    </p>
                  </div>

                  {drive.formStatus === 'confirmed' && (
                    <div
                      role="status"
                      className="border border-green border-l-4 border-l-green bg-paper px-4 py-3 text-sm text-ink"
                    >
                      <p className="font-bold text-green">Confirmed</p>
                      <p className="mt-0.5 text-slate-muted">
                        Your registration for {drive.companyName} is confirmed by the Placement
                        Office. No further upload is needed.
                      </p>
                    </div>
                  )}

                  {drive.formStatus === 'rejected' && drive.formRejectionReason && (
                    <div className="border border-red border-l-4 border-l-red bg-paper px-4 py-3 text-sm text-ink">
                      <p className="font-bold text-red">Submission rejected</p>
                      <p className="mt-1">Reason: {drive.formRejectionReason}</p>
                      {drive.canResubmit && drive.resubmitDeadline && (
                        <p className="mt-1 text-xs text-slate-muted">
                          You can resubmit until {formatDateTime(drive.resubmitDeadline)}.
                        </p>
                      )}
                    </div>
                  )}

                  {drive.registrationUrl &&
                    drive.isOpen &&
                    drive.formStatus !== 'confirmed' &&
                    drive.formStatus !== 'submitted' && (
                      <div>
                        <button
                          type="button"
                          onClick={() => void handleOpenCompanyForm()}
                          className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[2px] border-2 border-board bg-paper px-5 py-2 text-sm font-semibold text-board hover:bg-paper/80"
                        >
                          <ExternalLink className="h-4 w-4" aria-hidden="true" />
                          Open company form
                        </button>
                      </div>
                    )}

                  {drive.formProofFileId && (
                    <div className="flex flex-wrap items-center gap-3 text-sm text-ink">
                      <p>
                        Uploaded proof:{' '}
                        <a
                          href={`/api/files/${drive.formProofFileId}?inline=1`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-semibold text-board underline underline-offset-2"
                        >
                          View screenshot
                        </a>
                        {drive.formSubmittedAt && (
                          <span className="text-slate-muted">
                            {' '}
                            ({formatDateTime(drive.formSubmittedAt)})
                          </span>
                        )}
                      </p>
                      {drive.canResubmit &&
                        drive.formStatus === 'submitted' &&
                        !showReplaceProof &&
                        config.uploadsEnabled && (
                          <button
                            type="button"
                            onClick={() => setShowReplaceProof(true)}
                            className="inline-flex min-h-[36px] items-center rounded-[2px] border border-ink bg-paper px-3 py-1 text-xs font-semibold text-ink hover:bg-surface-alt"
                          >
                            Replace screenshot
                          </button>
                        )}
                    </div>
                  )}

                  {drive.canResubmit && drive.formStatus !== 'confirmed' && !config.uploadsEnabled && (
                    <div className="space-y-2 border-t border-rule pt-4">
                      <p className="text-sm text-slate-muted">
                        Screenshot uploads are disabled in this demo, so new company-form
                        submissions are turned off.
                      </p>
                      <button
                        type="button"
                        disabled
                        className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[2px] border border-ink/40 bg-surface-alt px-5 py-2 text-sm font-semibold text-slate-muted opacity-70"
                      >
                        <Upload className="h-4 w-4" aria-hidden="true" />
                        I have submitted
                      </button>
                    </div>
                  )}

                  {config.uploadsEnabled &&
                    drive.canResubmit &&
                    drive.formStatus !== 'confirmed' &&
                    (drive.formStatus !== 'submitted' || showReplaceProof) && (
                      <form
                        onSubmit={(e) => void handleSubmitProof(e)}
                        className="space-y-3 border-t border-rule pt-4"
                      >
                        <div>
                          <label
                            htmlFor="form-proof-file"
                            className="block text-sm font-semibold text-ink"
                          >
                            Proof screenshot (PNG, JPG, or PDF, max 5 MB)
                          </label>
                          <input
                            ref={proofInputRef}
                            id="form-proof-file"
                            type="file"
                            accept=".png,.jpg,.jpeg,.pdf,image/png,image/jpeg,application/pdf"
                            onChange={(e) => setProofFile(e.target.files?.[0] ?? null)}
                            className="mt-1 block min-h-[42px] w-full max-w-md rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm"
                          />
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="submit"
                            disabled={busy || !proofFile}
                            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[2px] bg-board px-5 py-2 text-sm font-semibold text-paper hover:bg-ink disabled:opacity-60"
                          >
                            <Upload className="h-4 w-4" aria-hidden="true" />
                            {busy
                              ? 'Uploading…'
                              : drive.formStatus === 'rejected'
                                ? 'Resubmit proof'
                                : drive.formStatus === 'submitted'
                                  ? 'Upload replacement'
                                  : 'I have submitted'}
                          </button>
                          {drive.formStatus === 'submitted' && showReplaceProof && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setShowReplaceProof(false);
                                setProofFile(null);
                                if (proofInputRef.current) proofInputRef.current.value = '';
                              }}
                              className="min-h-[44px] rounded-[2px] border border-ink bg-paper px-4 py-2 text-sm font-semibold text-ink hover:bg-surface-alt"
                            >
                              Cancel
                            </button>
                          )}
                        </div>
                      </form>
                    )}

                  {/* Single sharing consent checkbox shown once (before, during, and after submitting) */}
                  {(drive.canResubmit ||
                    drive.formStatus === 'submitted' ||
                    drive.formStatus === 'confirmed') && (
                    <label className="flex items-start gap-2 border-t border-rule pt-3 text-sm text-ink">
                      <input
                        type="checkbox"
                        checked={shareConsent}
                        onChange={(e) => void handleToggleConsent(e.target.checked)}
                        className="mt-1"
                      />
                      <span>
                        I agree to share my contact details and resume with {drive.companyName} for
                        this drive.
                      </span>
                    </label>
                  )}
                </div>
              )}

              {/* Share consent toggle for already-registered in-portal students */}
              {!isCompanyForm &&
                drive.applicationStatus !== null &&
                drive.applicationStatus !== 'withdrawn' && (
                  <div className="border-t border-rule bg-surface-alt px-4 py-3 sm:px-6">
                    <label className="flex items-start gap-2 text-sm text-ink">
                      <input
                        type="checkbox"
                        checked={shareConsent}
                        onChange={(e) => void handleToggleConsent(e.target.checked)}
                        className="mt-1"
                      />
                      <span>
                        I agree to share my contact details and resume with {drive.companyName}
                      </span>
                    </label>
                  </div>
                )}

              {/* Key facts row */}
              <dl className="grid grid-cols-1 gap-x-6 gap-y-4 border-t border-rule bg-surface-alt px-4 py-4 sm:grid-cols-2 sm:px-6 lg:grid-cols-3">
                <div>
                  <dt className="text-xs font-semibold text-slate-muted">Location</dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink">
                    {drive.location || 'Not announced yet'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold text-slate-muted">Package</dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink">
                    {drive.packageDetails || 'Not announced yet'}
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
                    {drive.maxArrears === null ? 'No arrear limit' : `Max ${drive.maxArrears} arrears`}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold text-slate-muted">
                    CGPA note (information only)
                  </dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink">
                    {drive.cgpaNote || 'Not announced yet'}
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

              {drive.images && drive.images.length > 0 && (
                <div className="border-t border-rule px-4 py-4 sm:px-6">
                  <h2 className="text-lg font-bold text-ink">Images</h2>
                  <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {drive.images.map((img) => (
                      <a
                        key={img.id}
                        href={img.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block border border-rule bg-surface-alt p-2"
                      >
                        <img
                          src={img.url}
                          alt={img.fileName}
                          className="max-h-72 w-full object-contain"
                        />
                      </a>
                    ))}
                  </div>
                </div>
              )}

              {(drive.companyLink || drive.companyWebsite || drive.driveEmail) && (
                <div className="flex flex-wrap gap-x-6 gap-y-2 border-t border-rule px-4 py-3 text-sm sm:px-6">
                  {drive.companyLink && (
                    <a
                      href={drive.companyLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-board hover:underline underline-offset-2"
                    >
                      Company link (opens another website)
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                  )}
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

            {/* Next steps (only sent by the server to registered / submitted / confirmed students) */}
            {drive.nextSteps && (
              <section className="border-2 border-board bg-paper">
                <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-6">
                  <h2 className="font-board text-lg font-bold text-paper">Next steps</h2>
                </div>
                <div className="space-y-4 px-4 py-5 sm:px-6">
                  <p className="whitespace-pre-line text-base leading-relaxed text-ink">
                    {drive.nextSteps.instructions}
                  </p>
                  {drive.nextSteps.linkUrl && (
                    <a
                      href={drive.nextSteps.linkUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-[2px] bg-board px-4 py-2 text-sm font-semibold text-paper hover:bg-ink"
                    >
                      Open link (opens another website)
                      <ExternalLink className="h-4 w-4" aria-hidden="true" />
                    </a>
                  )}
                  {drive.nextSteps.images.length > 0 && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {drive.nextSteps.images.map((img) => (
                        <a
                          key={img.id}
                          href={img.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="block border border-rule bg-surface-alt p-2"
                        >
                          <img
                            src={img.url}
                            alt={img.fileName}
                            className="max-h-72 w-full object-contain"
                          />
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* Round Progress */}
            <section className="border border-ink bg-paper">
              <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-6">
                <h2 className="font-board text-lg font-bold text-paper">Selection rounds</h2>
              </div>
              <div className="px-4 py-5 sm:px-6">
                {drive.rounds.length === 0 ? (
                  <p className="text-sm font-semibold text-slate-muted">Not announced yet</p>
                ) : (
                  <RoundProgressLine rounds={drive.rounds} />
                )}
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
