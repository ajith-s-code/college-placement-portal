import { Check, ExternalLink, Upload, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ApiError, apiRequest } from '../lib/api';
import {
  FORM_STATUS_LABELS,
  formStatusBadgeClass,
  type CompanyFormStatus,
} from '../lib/formStatus';
import { formatDateTime } from '../lib/time';
import { EmptyState, ErrorBanner, LoadingBoard, SuccessBanner } from './FeedbackStates';

interface FormSubmissionRow {
  studentId: string;
  name: string;
  email: string;
  registerNo: string;
  departmentName: string;
  departmentStream: 'aided' | 'unaided';
  batchYear: number;
  formStatus: CompanyFormStatus;
  proofFileId: string | null;
  proofUrl: string | null;
  rejectionReason: string | null;
  shareConsent: boolean;
  submittedAt: string | null;
  reviewedAt: string | null;
  confirmedVia: string | null;
  applicationId: string | null;
  applicationStatus: string | null;
}

interface PaginatedSubmissions {
  items: FormSubmissionRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

interface CsvMatchPreview {
  totalRows: number;
  matchedCount: number;
  mismatchCount: number;
  canConfirm: boolean;
  matches: Array<{
    rowNumber: number;
    registerNo: string;
    studentName: string;
    previousFormStatus: CompanyFormStatus;
    willCreateApplication: boolean;
    shareConsent: boolean;
  }>;
  mismatches: Array<{ rowNumber: number; registerNo: string; reason: string }>;
}

export function CompanyFormOfficerPanel({
  driveId,
  onChanged,
}: {
  driveId: string;
  onChanged?: () => void;
}) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [data, setData] = useState<PaginatedSubmissions | null>(null);
  const { config } = useAuth();
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Reject form state
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  // Company CSV match state
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<CsvMatchPreview | null>(null);
  const [confirmCsv, setConfirmCsv] = useState(false);
  const [busyCsv, setBusyCsv] = useState(false);

  const loadSubmissions = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true);
    setError(null);
    const params = new URLSearchParams({ page: String(page), limit: '25' });
    if (statusFilter) params.set('status', statusFilter);
    try {
      const res = await apiRequest<PaginatedSubmissions>(
        `/api/officer/drives/${driveId}/form-submissions?${params.toString()}`,
      );
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load company form submissions.');
    } finally {
      setLoading(false);
    }
  }, [driveId, page, statusFilter]);

  useEffect(() => {
    void loadSubmissions(true);
  }, [loadSubmissions]);

  const handleConfirm = async (student: FormSubmissionRow) => {
    setError(null);
    setSuccess(null);
    setBusyId(student.studentId);
    try {
      await apiRequest(`/api/officer/drives/${driveId}/form-submissions/${student.studentId}/confirm`, {
        method: 'POST',
      });
      await loadSubmissions(false);
      onChanged?.();
      setSuccess(`Confirmed ${student.name}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not confirm submission.');
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (student: FormSubmissionRow) => {
    const trimmed = rejectReason.trim();
    if (trimmed.length < 2) {
      setError('Enter a reason before rejecting.');
      return;
    }
    setError(null);
    setSuccess(null);
    setBusyId(student.studentId);
    try {
      await apiRequest(`/api/officer/drives/${driveId}/form-submissions/${student.studentId}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: trimmed }),
      });
      setRejectingId(null);
      setRejectReason('');
      await loadSubmissions(false);
      onChanged?.();
      setSuccess(`Rejected ${student.name}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reject submission.');
    } finally {
      setBusyId(null);
    }
  };

  const handlePreviewCsv = async (event: FormEvent) => {
    event.preventDefault();
    if (!csvFile) return;
    setError(null);
    setSuccess(null);
    setPreview(null);
    setConfirmCsv(false);
    setBusyCsv(true);
    try {
      const formData = new FormData();
      formData.append('file', csvFile);
      const res = await apiRequest<CsvMatchPreview>(
        `/api/officer/drives/${driveId}/form-submissions/import/preview`,
        { method: 'POST', body: formData },
      );
      setPreview(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not preview CSV file.');
    } finally {
      setBusyCsv(false);
    }
  };

  const handleConfirmCsv = async () => {
    if (!csvFile || !preview?.canConfirm) return;
    setError(null);
    setSuccess(null);
    setBusyCsv(true);
    try {
      const formData = new FormData();
      formData.append('file', csvFile);
      const res = await apiRequest<{ confirmedCount: number }>(
        `/api/officer/drives/${driveId}/form-submissions/import/confirm`,
        { method: 'POST', body: formData },
      );
      setPreview(null);
      setConfirmCsv(false);
      setCsvFile(null);
      if (fileRef.current) fileRef.current.value = '';
      await loadSubmissions(false);
      onChanged?.();
      setSuccess(`Confirmed ${res.confirmedCount} student registrations.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not import company applicant list.');
    } finally {
      setBusyCsv(false);
    }
  };

  return (
    <section className="border border-ink bg-paper">
      <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-6">
        <h2 className="font-board text-lg font-bold text-paper">Company form submissions</h2>
      </div>

      <div className="space-y-5 px-4 py-5 sm:px-6">
        {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}
        {error && <ErrorBanner message={error} onRetry={() => void loadSubmissions(true)} />}

        {/* Match company applicant CSV */}
        <div className="space-y-3 border border-rule bg-surface-alt p-4">
          <h3 className="text-sm font-bold text-ink">Upload company applicant list (CSV)</h3>
          <p className="text-xs text-slate-muted">
            Required column: <code>register_no</code>. Matches eligible students and marks them
            Confirmed, even after the deadline or after the drive is closed. Share consent is never
            assumed automatically.
          </p>
          <form
            onSubmit={(e) => void handlePreviewCsv(e)}
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
          >
            <div className="flex-1">
              <label htmlFor="company-applicant-csv" className="block text-xs font-semibold text-ink">
                Company applicant CSV
              </label>
              <input
                ref={fileRef}
                id="company-applicant-csv"
                type="file"
                accept=".csv,text/csv"
                onChange={(e) => {
                  setCsvFile(e.target.files?.[0] ?? null);
                  setPreview(null);
                  setConfirmCsv(false);
                }}
                className="mt-1 block min-h-[40px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={busyCsv || !csvFile}
              className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 rounded-[2px] border border-ink bg-paper px-4 py-1.5 text-sm font-semibold text-ink hover:bg-surface-alt disabled:opacity-60"
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              {busyCsv ? 'Checking…' : 'Preview matches'}
            </button>
          </form>

          {preview && (
            <div className="space-y-3 border-t border-rule pt-3">
              <div className="flex flex-wrap gap-2 text-xs font-semibold">
                <span className="border border-rule bg-paper px-2.5 py-1 text-ink">
                  Total: {preview.totalRows}
                </span>
                <span className="border border-green/40 bg-paper px-2.5 py-1 text-green">
                  Matched: {preview.matchedCount}
                </span>
                <span
                  className={`border px-2.5 py-1 ${
                    preview.mismatchCount > 0 ? 'border-red/40 bg-paper text-red' : 'border-rule bg-paper text-ink'
                  }`}
                >
                  Mismatches: {preview.mismatchCount}
                </span>
              </div>

              {preview.mismatches.length > 0 && (
                <ul className="divide-y divide-rule border border-red/40 border-l-4 border-l-red bg-paper text-xs">
                  {preview.mismatches.map((m, idx) => (
                    <li key={idx} className="px-3 py-2 text-red">
                      Row {m.rowNumber} ({m.registerNo || 'blank'}): {m.reason}
                    </li>
                  ))}
                </ul>
              )}

              {preview.matches.length > 0 && (
                <div className="max-h-56 overflow-y-auto border border-rule bg-paper">
                  <ul className="divide-y divide-rule text-xs">
                    {preview.matches.map((m) => (
                      <li key={m.registerNo} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                        <span className="font-semibold text-ink">
                          {m.registerNo} · {m.studentName}
                        </span>
                        <span className="text-slate-muted">
                          {FORM_STATUS_LABELS[m.previousFormStatus]} → Confirmed
                          {m.willCreateApplication ? ' (new record, no share consent)' : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {preview.canConfirm && config.demoMode && (
                <p className="border border-rule bg-surface-alt px-3 py-2 text-sm text-slate-muted">
                  CSV preview is enabled, but confirming CSV imports is disabled in this demo.
                </p>
              )}

              {preview.canConfirm && !config.demoMode && !confirmCsv && (
                <button
                  type="button"
                  onClick={() => setConfirmCsv(true)}
                  className="min-h-[40px] rounded-[2px] bg-board px-4 py-1.5 text-sm font-semibold text-paper hover:bg-ink"
                >
                  Confirm {preview.matchedCount}{' '}
                  {preview.matchedCount === 1 ? 'student' : 'students'}
                </button>
              )}

              {preview.canConfirm && !config.demoMode && confirmCsv && (
                <div className="flex flex-wrap items-center gap-2 border border-amber bg-paper px-3 py-2.5">
                  <span className="text-sm font-semibold text-ink">
                    Mark {preview.matchedCount} matched students as Confirmed?
                  </span>
                  <button
                    type="button"
                    disabled={busyCsv}
                    onClick={() => void handleConfirmCsv()}
                    className="min-h-[36px] rounded-[2px] bg-board px-3.5 py-1 text-sm font-semibold text-paper disabled:opacity-60"
                  >
                    {busyCsv ? 'Saving…' : 'Confirm import'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmCsv(false)}
                    className="min-h-[36px] rounded-[2px] border border-ink bg-paper px-3 py-1 text-sm font-semibold text-ink"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Status filters */}
        <div className="flex flex-wrap gap-2">
          {[
            { value: '', label: 'All' },
            { value: 'submitted', label: 'Submitted (not verified)' },
            { value: 'confirmed', label: 'Confirmed' },
            { value: 'rejected', label: 'Rejected' },
            { value: 'not_submitted', label: 'Not submitted yet' },
          ].map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => {
                setPage(1);
                setStatusFilter(opt.value);
              }}
              className={`min-h-[36px] rounded-[2px] px-3 py-1 text-xs font-semibold ${
                statusFilter === opt.value
                  ? 'bg-board text-paper'
                  : 'border border-ink bg-paper text-ink hover:bg-surface-alt'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {loading && <LoadingBoard label="Loading form submissions…" />}
        {!loading && data && data.items.length === 0 && (
          <EmptyState
            title="No matching students"
            description="No students match this filter for this drive."
          />
        )}
        {!loading && data && data.items.length > 0 && (
          <>
            <ul className="divide-y divide-rule border border-rule">
              {data.items.map((row) => (
                <li key={row.studentId} className="space-y-2.5 px-4 py-3.5">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-ink">
                          {row.registerNo} · {row.name}
                        </span>
                        <span
                          className={`rounded-[2px] px-2 py-0.5 text-xs font-semibold ${formStatusBadgeClass(row.formStatus)}`}
                        >
                          {FORM_STATUS_LABELS[row.formStatus]}
                        </span>
                        {row.applicationStatus === 'withdrawn' && (
                          <span className="rounded-[2px] border border-red px-2 py-0.5 text-xs font-semibold text-red">
                            Withdrawn
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-muted">
                        {row.email} · Batch {row.batchYear}
                        {row.submittedAt ? ` · Submitted ${formatDateTime(row.submittedAt)}` : ''}
                        {row.confirmedVia ? ` · Confirmed via ${row.confirmedVia}` : ''}
                        {' · '}
                        {row.shareConsent ? 'Agreed to share details' : 'No share consent'}
                      </p>
                      {row.rejectionReason && (
                        <p className="text-xs font-semibold text-red">
                          Rejection reason: {row.rejectionReason}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {row.proofUrl && (
                        <a
                          href={row.proofUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-[2px] border border-ink bg-paper px-2.5 text-xs font-semibold text-ink hover:bg-surface-alt"
                        >
                          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                          View proof
                        </a>
                      )}
                      {row.applicationStatus !== 'withdrawn' && row.formStatus !== 'confirmed' && (
                        <button
                          type="button"
                          disabled={busyId === row.studentId}
                          onClick={() => void handleConfirm(row)}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-[2px] bg-green px-3 text-xs font-semibold text-paper hover:opacity-90 disabled:opacity-60"
                        >
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          Confirm
                        </button>
                      )}
                      {row.applicationStatus !== 'withdrawn' &&
                        (row.formStatus === 'submitted' || row.formStatus === 'confirmed') && (
                          <button
                            type="button"
                            onClick={() => {
                              setRejectingId(row.studentId);
                              setRejectReason('');
                            }}
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-[2px] border border-red bg-paper px-3 text-xs font-semibold text-red hover:bg-surface-alt"
                          >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                            Reject
                          </button>
                        )}
                    </div>
                  </div>

                  {rejectingId === row.studentId && (
                    <div className="flex flex-col gap-2 border border-red/40 bg-surface-alt p-3 sm:flex-row sm:items-center">
                      <input
                        type="text"
                        aria-label={`Rejection reason for ${row.name}`}
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        placeholder="Reason (shown to student)"
                        className="min-h-[38px] flex-1 rounded-[2px] border border-ink/40 bg-paper px-3 text-sm text-ink"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={busyId === row.studentId}
                          onClick={() => void handleReject(row)}
                          className="min-h-[38px] rounded-[2px] bg-red px-3 py-1 text-xs font-semibold text-paper disabled:opacity-60"
                        >
                          Confirm reject
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRejectingId(null);
                            setRejectReason('');
                          }}
                          className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3 py-1 text-xs font-semibold text-ink"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>

            {data.pagination.totalPages > 1 && (
              <div className="flex items-center justify-between gap-2 text-sm">
                <span className="text-slate-muted">
                  Page {data.pagination.page} of {data.pagination.totalPages}
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => p - 1)}
                    className="min-h-[36px] rounded-[2px] border border-ink bg-paper px-3 text-xs font-semibold text-ink disabled:opacity-50"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={page >= data.pagination.totalPages}
                    onClick={() => setPage((p) => p + 1)}
                    className="min-h-[36px] rounded-[2px] border border-ink bg-paper px-3 text-xs font-semibold text-ink disabled:opacity-50"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
