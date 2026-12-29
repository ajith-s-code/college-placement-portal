import { useCallback, useEffect, useState } from 'react';
import { ApiError, apiRequest } from '../lib/api';
import {
  FORM_STATUS_LABELS,
  formStatusBadgeClass,
  type CompanyFormStatus,
} from '../lib/formStatus';
import { formatDateTime } from '../lib/time';
import { EmptyState, ErrorBanner, LoadingBoard } from './FeedbackStates';

interface TrackingRow {
  studentId: string;
  name: string;
  email: string;
  registerNo: string;
  batchYear: number;
  formStatus: CompanyFormStatus;
  rejectionReason: string | null;
  submittedAt: string | null;
  reviewedAt: string | null;
  confirmedVia: string | null;
  applicationStatus: string | null;
}

interface PaginatedTracking {
  registrationType: 'in_portal' | 'company_form';
  items: TrackingRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export function CompanyFormCoordinatorPanel({ driveId }: { driveId: string }) {
  const [data, setData] = useState<PaginatedTracking | null>(null);
  const [notSubmittedOnly, setNotSubmittedOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ page: String(page), limit: '25' });
    if (notSubmittedOnly) params.set('filter', 'not_submitted');
    try {
      const res = await apiRequest<PaginatedTracking>(
        `/api/coordinator/drives/${driveId}/form-tracking?${params.toString()}`,
      );
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load company form statuses.');
    } finally {
      setLoading(false);
    }
  }, [driveId, page, notSubmittedOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section aria-label="Company form statuses" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => {
            setPage(1);
            setNotSubmittedOnly(false);
          }}
          className={`min-h-[38px] rounded-[2px] px-3.5 py-1.5 text-sm font-semibold ${
            !notSubmittedOnly
              ? 'bg-board text-paper'
              : 'border border-ink bg-paper text-ink hover:bg-surface-alt'
          }`}
        >
          All students
        </button>
        <button
          type="button"
          onClick={() => {
            setPage(1);
            setNotSubmittedOnly(true);
          }}
          className={`min-h-[38px] rounded-[2px] px-3.5 py-1.5 text-sm font-semibold ${
            notSubmittedOnly
              ? 'bg-board text-paper'
              : 'border border-ink bg-paper text-ink hover:bg-surface-alt'
          }`}
        >
          Has not submitted
        </button>
      </div>

      {loading && <LoadingBoard label="Loading form statuses…" />}
      {!loading && error && <ErrorBanner message={error} onRetry={() => void load()} />}
      {!loading && !error && data && data.items.length === 0 && (
        <EmptyState
          title="No students found"
          description={
            notSubmittedOnly
              ? 'Every eligible student in your course has submitted the company form.'
              : 'No eligible students in your course match this drive.'
          }
        />
      )}
      {!loading && !error && data && data.items.length > 0 && (
        <>
          <ul className="divide-y divide-rule border border-ink bg-paper">
            {data.items.map((row) => (
              <li
                key={row.studentId}
                className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="text-base font-bold text-ink">{row.name}</p>
                  <p className="text-sm text-slate-muted">
                    {row.registerNo} · {row.email} · Batch {row.batchYear}
                  </p>
                  {row.submittedAt && (
                    <p className="text-xs text-slate-muted">
                      Submitted {formatDateTime(row.submittedAt)}
                    </p>
                  )}
                  {row.rejectionReason && (
                    <p className="text-xs font-semibold text-red">
                      Rejected: {row.rejectionReason}
                    </p>
                  )}
                </div>
                <span
                  className={`w-fit shrink-0 rounded-[2px] px-2.5 py-1 text-xs font-semibold ${formStatusBadgeClass(row.formStatus)}`}
                >
                  {FORM_STATUS_LABELS[row.formStatus]}
                </span>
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
                  className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3 text-sm font-semibold text-ink disabled:opacity-50"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={page >= data.pagination.totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3 text-sm font-semibold text-ink disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
