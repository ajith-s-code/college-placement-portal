import { ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { EmptyState, ErrorBanner, LoadingBoard } from '../components/FeedbackStates';
import { StatusFlap, type BoardStatus } from '../components/StatusFlap';
import { ApiError, apiRequest } from '../lib/api';
import { formatCourseStandalone } from '../lib/courses';
import { formatDateTime, formatDriveDate } from '../lib/time';

interface CoordinatorOverview {
  department: {
    id: number;
    code: string;
    name: string;
    stream?: 'aided' | 'unaided';
  };
  totalStudents: number;
  openDrives: number;
  activeRegistrations: number;
  selections: number;
}

interface CoordinatorDriveRow {
  id: string;
  title: string;
  companyName: string;
  location: string | null;
  packageDetails: string | null;
  driveDate: string;
  deadline: string;
  status: string;
  eligibleCount: number;
  registeredCount: number;
}

interface PaginatedDrives {
  items: CoordinatorDriveRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

function getDriveBoardStatus(drive: CoordinatorDriveRow): BoardStatus {
  if (drive.status === 'cancelled') return 'cancelled';
  if (drive.status === 'closed') return 'closed';
  const deadlineMs = new Date(drive.deadline).getTime();
  if (Number.isFinite(deadlineMs) && deadlineMs < Date.now()) return 'closed';
  return 'open';
}

export function CoordinatorDashboardPage() {
  const [overview, setOverview] = useState<CoordinatorOverview | null>(null);
  const [drives, setDrives] = useState<PaginatedDrives | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [overviewRes, drivesRes] = await Promise.all([
        apiRequest<CoordinatorOverview>('/api/coordinator/overview'),
        apiRequest<PaginatedDrives>(`/api/coordinator/drives?page=${page}&limit=20`),
      ]);
      setOverview(overviewRes);
      setDrives(drivesRes);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load department data.');
    } finally {
      setLoading(false);
    }
  }, [page]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const courseLabel = overview ? formatCourseStandalone(overview.department) : 'Your course';

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-col gap-2 border-b-2 border-ink pb-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-4xl font-extrabold leading-none text-ink sm:text-5xl">
              Follow-up list
            </h1>
            <p className="mt-1.5 text-sm font-semibold text-board">{courseLabel}</p>
          </div>
          <span className="inline-flex w-fit shrink-0 items-center border border-rule bg-surface-alt px-2.5 py-1 text-xs font-semibold text-ink">
            Read-only view
          </span>
        </div>

        {loading && <LoadingBoard label="Loading course drives…" />}
        {!loading && error && <ErrorBanner message={error} onRetry={() => void loadData()} />}

        {!loading && !error && overview && drives && (
          <>
            {/* Flat ruled summary strip (not a card grid) */}
            <dl className="grid grid-cols-2 divide-y divide-rule border border-ink bg-paper sm:grid-cols-4 sm:divide-x sm:divide-y-0">
              <div className="px-4 py-3 odd:border-r odd:border-rule sm:odd:border-r-0">
                <dt className="text-xs font-semibold text-slate-muted">Active students</dt>
                <dd className="font-board mt-0.5 text-3xl font-extrabold leading-none text-ink">
                  {overview.totalStudents}
                </dd>
              </div>
              <div className="px-4 py-3">
                <dt className="text-xs font-semibold text-slate-muted">Open drives</dt>
                <dd className="font-board mt-0.5 text-3xl font-extrabold leading-none text-board">
                  {overview.openDrives}
                </dd>
              </div>
              <div className="px-4 py-3 odd:border-r odd:border-rule sm:odd:border-r-0">
                <dt className="text-xs font-semibold text-slate-muted">Registrations</dt>
                <dd className="font-board mt-0.5 text-3xl font-extrabold leading-none text-ink">
                  {overview.activeRegistrations}
                </dd>
              </div>
              <div className="px-4 py-3">
                <dt className="text-xs font-semibold text-slate-muted">Selected</dt>
                <dd className="font-board mt-0.5 text-3xl font-extrabold leading-none text-green">
                  {overview.selections}
                </dd>
              </div>
            </dl>

            <section aria-labelledby="course-drives-heading" className="space-y-3">
              <h2
                id="course-drives-heading"
                className="text-2xl font-bold leading-tight text-ink"
              >
                Drives for your course
              </h2>

              {drives.items.length === 0 ? (
                <EmptyState
                  title="No drives yet"
                  description="Published drives open to your course will appear here."
                />
              ) : (
                <ul className="divide-y divide-rule border border-ink bg-paper">
                  {drives.items.map((drive) => {
                    const boardStatus = getDriveBoardStatus(drive);
                    const notRegistered = Math.max(0, drive.eligibleCount - drive.registeredCount);
                    const showFollowUpHighlight = boardStatus === 'open' && notRegistered > 0;

                    return (
                      <li
                        key={drive.id}
                        className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <StatusFlap status={boardStatus} />
                            <h3 className="text-lg font-bold leading-tight text-ink">
                              {drive.companyName} — {drive.title}
                            </h3>
                          </div>

                          <p className="text-sm text-slate-muted">
                            Closes {formatDateTime(drive.deadline)} · Drive date{' '}
                            {formatDriveDate(drive.driveDate)}
                            {drive.location ? ` · ${drive.location}` : ''}
                            {drive.packageDetails ? ` · ${drive.packageDetails}` : ''}
                          </p>

                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                            <span className="font-semibold text-ink">
                              Registered: {drive.registeredCount} of {drive.eligibleCount} eligible
                            </span>
                            {showFollowUpHighlight ? (
                              <span className="inline-flex items-center rounded-[2px] bg-amber px-2 py-0.5 text-sm font-bold text-ink">
                                {notRegistered} not registered yet
                              </span>
                            ) : (
                              <span className="text-slate-muted">
                                {notRegistered} not registered
                              </span>
                            )}
                          </div>
                        </div>

                        <Link
                          to={`/coordinator/drives/${drive.id}`}
                          className="inline-flex min-h-[40px] w-full shrink-0 items-center justify-center gap-1 rounded-[2px] border border-ink bg-paper px-3.5 py-2 text-sm font-semibold text-ink hover:bg-board hover:text-paper sm:w-auto"
                        >
                          View details
                          <ChevronRight className="h-4 w-4" aria-hidden="true" />
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}

              {drives.pagination.totalPages > 1 && (
                <div className="flex items-center justify-between gap-3 pt-1">
                  <p className="text-sm text-slate-muted">
                    Page {drives.pagination.page} of {drives.pagination.totalPages}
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
                      disabled={page >= drives.pagination.totalPages}
                      onClick={() => setPage((p) => p + 1)}
                      className="min-h-[40px] rounded-[2px] border border-ink bg-paper px-3 py-1.5 text-sm font-semibold text-ink disabled:opacity-50"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </AppShell>
  );
}
