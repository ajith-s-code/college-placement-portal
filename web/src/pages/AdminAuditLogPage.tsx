import { Search } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { AppShell } from '../components/AppShell';
import { EmptyState, ErrorBanner, LoadingBoard } from '../components/FeedbackStates';
import { ApiError, apiRequest } from '../lib/api';
import { formatDateTime } from '../lib/time';

interface AuditLogRow {
  id: string;
  actorId: string | null;
  actorEmail: string | null;
  action: string;
  details: Record<string, unknown> | null;
  createdAt: string;
}

interface PaginatedAuditLogs {
  items: AuditLogRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

const ACTION_LABELS: Record<string, string> = {
  'department.created': 'Department added',
  'department.updated': 'Department updated',
  'department.deleted': 'Department deleted',
  'department.restored': 'Department restored',
  'staff.created': 'Staff account added',
  'staff.updated': 'Staff account updated',
  'staff.deleted': 'Staff account deleted',
  'staff.restored': 'Staff account restored',
  'super_admin.email_changed_cli': 'Super Admin email changed (local CLI)',
  'staff.activation_resent': 'Activation link resent',
  'student.created': 'Student added',
  'student.updated': 'Student updated',
  'student.deleted': 'Student deleted',
  'student.restored': 'Student restored',
  'company.restored': 'Company restored',
  'drive.restored': 'Drive restored',
  'drive.round_restored': 'Drive round restored',
  'results.restored': 'Result restored',
  'prep.restored': 'Prep material restored',
  'auth.mfa_enrolled': 'Two-step login enabled',
  'auth.mfa_reset_by_admin': 'Two-step login reset',
  'auth.mfa_cli_reset': 'Two-step login reset (CLI)',
  'upload.malware_blocked': 'Infected upload blocked',
  'upload.scan_unavailable': 'Upload blocked (scanner unavailable)',
  'auth.email_changed': 'Email address updated',
  'student.profile_change_requested': 'Profile change requested',
  'student.email_change_requested': 'Email change requested',
  'profile_change.approved': 'Profile change approved',
  'profile_change.rejected': 'Profile change rejected',
  'company.created': 'Company added',
  'company.updated': 'Company updated',
  'company.deleted': 'Company deleted',
  'drive.created': 'Drive created',
  'drive.updated': 'Drive updated',
  'drive.deleted': 'Drive deleted',
  'drive.status_changed': 'Drive status changed',
  'drive.rounds_updated': 'Drive rounds updated',
  'drive.round_deleted': 'Drive round deleted',
  'students.imported': 'Students imported',
  'students.csv_imported': 'Students imported',
  'results.confirmed': 'Results uploaded',
  'results.csv_uploaded': 'Results uploaded',
  'results.updated': 'Result updated',
  'results.deleted': 'Result deleted',
  'result.updated': 'Result updated',
  'result.deleted': 'Result deleted',
  'prep.created': 'Prep material added',
  'prep.updated': 'Prep material updated',
  'prep.deleted': 'Prep material removed',
  'form.submitted': 'Company form submitted',
  'form.resubmitted': 'Company form resubmitted',
  'form.confirmed': 'Company form confirmed',
  'form.rejected': 'Company form rejected',
  'form.csv_imported': 'Company applicant CSV imported',
  'drive.export_csv': 'Registered students exported (CSV)',
  'drive.export_resumes_zip': 'Resumes exported (ZIP)',
};

function formatActionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action.replace(/[._]/g, ' ');
}

function summarizeDetails(details: Record<string, unknown> | null): string | null {
  if (!details) return null;
  const entries = Object.entries(details).filter(([, value]) => value !== null && value !== undefined);
  if (entries.length === 0) return null;
  return entries
    .map(([key, value]) => {
      const formattedValue =
        typeof value === 'object' ? JSON.stringify(value) : String(value);
      return `${key}: ${formattedValue}`;
    })
    .join(' · ');
}

export function AdminAuditLogPage({ subNav }: { subNav?: ReactNode } = {}) {
  const [data, setData] = useState<PaginatedAuditLogs | null>(null);
  const [filterInput, setFilterInput] = useState('');
  const [activeAction, setActiveAction] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ page: String(page), limit: '25' });
    if (activeAction) params.set('action', activeAction);
    try {
      const res = await apiRequest<PaginatedAuditLogs>(
        `/api/super-admin/audit-logs?${params.toString()}`,
      );
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load activity log.');
    } finally {
      setLoading(false);
    }
  }, [page, activeAction]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const handleFilter = (event: FormEvent) => {
    event.preventDefault();
    setPage(1);
    setActiveAction(filterInput.trim());
  };

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="border-b-2 border-ink pb-3">
          <h1 className="text-4xl font-extrabold leading-none text-ink sm:text-5xl">
            Activity log
          </h1>
          <p className="mt-1.5 text-sm text-slate-muted">
            Record of account, course, drive, and result changes.
          </p>
        </div>

        {subNav}

        <form
          onSubmit={handleFilter}
          className="flex flex-col gap-2 sm:flex-row sm:items-center"
        >
          <label className="relative flex-1">
            <span className="sr-only">Filter by action</span>
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-muted"
              aria-hidden="true"
            />
            <input
              type="text"
              value={filterInput}
              onChange={(e) => setFilterInput(e.target.value)}
              placeholder="Filter by exact action (e.g. staff.created)"
              className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper py-2 pr-3 pl-9 text-sm text-ink"
            />
          </label>
          <div className="flex gap-2">
            <button
              type="submit"
              className="min-h-[42px] rounded-[2px] bg-board px-4 py-2 text-sm font-semibold text-paper hover:bg-ink"
            >
              Filter
            </button>
            {activeAction && (
              <button
                type="button"
                onClick={() => {
                  setFilterInput('');
                  setActiveAction('');
                  setPage(1);
                }}
                className="min-h-[42px] rounded-[2px] border border-ink bg-paper px-3.5 py-2 text-sm font-semibold text-ink hover:bg-surface-alt"
              >
                Clear
              </button>
            )}
          </div>
        </form>

        {loading && <LoadingBoard label="Loading activity log…" />}
        {!loading && error && <ErrorBanner message={error} onRetry={() => void loadLogs()} />}

        {!loading && !error && data && (
          <>
            {data.items.length === 0 ? (
              <EmptyState
                title="No activity found"
                description={
                  activeAction
                    ? `No entries match "${activeAction}".`
                    : 'Sensitive actions will be recorded here automatically.'
                }
              />
            ) : (
              <ul className="divide-y divide-rule border border-ink bg-paper">
                {data.items.map((item) => {
                  const summary = summarizeDetails(item.details);
                  return (
                    <li key={item.id} className="space-y-1 px-4 py-3.5">
                      <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
                        <div className="flex flex-wrap items-baseline gap-2">
                          <h2 className="text-base font-bold text-ink">
                            {formatActionLabel(item.action)}
                          </h2>
                          <span className="text-xs text-slate-muted">{item.action}</span>
                        </div>
                        <span className="shrink-0 text-xs font-semibold text-slate-muted">
                          {formatDateTime(item.createdAt)}
                        </span>
                      </div>
                      <p className="text-sm text-ink">
                        By {item.actorEmail ?? 'System'}
                      </p>
                      {summary && (
                        <p className="break-words text-xs text-slate-muted">{summary}</p>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {data.pagination.totalPages > 1 && (
              <div className="flex items-center justify-between gap-3 pt-1">
                <p className="text-sm text-slate-muted">
                  Page {data.pagination.page} of {data.pagination.totalPages}
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => p - 1)}
                    className="min-h-[40px] rounded-[2px] border border-ink bg-paper px-3 py-1.5 text-sm font-semibold text-ink disabled:opacity-50"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={page >= data.pagination.totalPages}
                    onClick={() => setPage((p) => p + 1)}
                    className="min-h-[40px] rounded-[2px] border border-ink bg-paper px-3 py-1.5 text-sm font-semibold text-ink disabled:opacity-50"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </AppShell>
  );
}
