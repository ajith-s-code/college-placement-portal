import { Search } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { AppShell } from '../components/AppShell';
import { EmptyState, ErrorBanner, LoadingBoard } from '../components/FeedbackStates';
import { ApiError, apiRequest } from '../lib/api';
import { formatCourseStandalone } from '../lib/courses';
import { formatDateTime } from '../lib/time';

type StudentFilter = 'all' | 'never_signed_in' | 'not_registered';

interface CoordinatorOverview {
  department: {
    id: number;
    code: string;
    name: string;
    stream?: 'aided' | 'unaided';
  };
}

interface CoordinatorStudentRow {
  id: string;
  name: string;
  registerNo: string;
  batchYear: number;
  isActive: boolean;
  activatedAt: string | null;
  lastLoginAt: string | null;
  registeredDrivesCount: number;
  selectedCount: number;
  selectedDrives: Array<{
    driveId: string;
    companyName: string;
    title: string;
  }>;
}

interface PaginatedStudents {
  items: CoordinatorStudentRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

function renderAccountStatus(student: CoordinatorStudentRow) {
  if (!student.activatedAt) {
    return (
      <span className="inline-flex w-fit items-center rounded-[2px] bg-amber px-2 py-0.5 text-xs font-bold text-ink">
        Not activated
      </span>
    );
  }
  if (!student.lastLoginAt) {
    return (
      <span className="inline-flex w-fit items-center rounded-[2px] bg-rule px-2 py-0.5 text-xs font-semibold text-ink">
        Never signed in
      </span>
    );
  }
  return (
    <span className="text-xs font-semibold text-ink">
      Last signed in: {formatDateTime(student.lastLoginAt)}
    </span>
  );
}

export function CoordinatorStudentsPage() {
  const [courseLabel, setCourseLabel] = useState<string>('Your course');
  const [data, setData] = useState<PaginatedStudents | null>(null);
  const [filter, setFilter] = useState<StudentFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void apiRequest<CoordinatorOverview>('/api/coordinator/overview')
      .then((res) => setCourseLabel(formatCourseStandalone(res.department)))
      .catch(() => {
        // Main list request handles error display.
      });
  }, []);

  const loadStudents = useCallback(async () => {
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({
      page: String(page),
      limit: '25',
      filter,
    });
    if (activeQuery) {
      params.set('q', activeQuery);
    }
    try {
      const res = await apiRequest<PaginatedStudents>(
        `/api/coordinator/students?${params.toString()}`,
      );
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load students.');
    } finally {
      setLoading(false);
    }
  }, [page, filter, activeQuery]);

  useEffect(() => {
    void loadStudents();
  }, [loadStudents]);

  const handleSearch = (event: FormEvent) => {
    event.preventDefault();
    setPage(1);
    setActiveQuery(searchInput.trim());
  };

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-col gap-2 border-b-2 border-ink pb-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-4xl font-extrabold leading-none text-ink sm:text-5xl">
              Students
            </h1>
            <p className="mt-1.5 text-sm font-semibold text-board">{courseLabel}</p>
          </div>
          <span className="inline-flex w-fit shrink-0 items-center border border-rule bg-surface-alt px-2.5 py-1 text-xs font-semibold text-ink">
            Read-only view
          </span>
        </div>

        <div className="space-y-3">
          <form
            onSubmit={handleSearch}
            className="flex flex-col gap-2 sm:flex-row sm:items-center"
          >
            <label className="relative flex-1">
              <span className="sr-only">Search students</span>
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-muted"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search by name or register number"
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper py-2 pr-3 pl-9 text-sm text-ink"
              />
            </label>
            <div className="flex gap-2">
              <button
                type="submit"
                className="min-h-[42px] rounded-[2px] bg-board px-4 py-2 text-sm font-semibold text-paper hover:bg-ink"
              >
                Search
              </button>
              {activeQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput('');
                    setActiveQuery('');
                    setPage(1);
                  }}
                  className="min-h-[42px] rounded-[2px] border border-ink bg-paper px-3.5 py-2 text-sm font-semibold text-ink hover:bg-surface-alt"
                >
                  Clear
                </button>
              )}
            </div>
          </form>

          <div
            role="group"
            aria-label="Filter students"
            className="flex flex-wrap gap-2"
          >
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'never_signed_in', label: 'Never signed in' },
                { id: 'not_registered', label: 'Not registered for any drive' },
              ] as const
            ).map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={filter === option.id}
                onClick={() => {
                  setFilter(option.id);
                  setPage(1);
                }}
                className={`min-h-[40px] rounded-[2px] border border-ink px-3.5 py-1.5 text-sm font-semibold ${
                  filter === option.id
                    ? 'bg-board text-paper'
                    : 'bg-paper text-ink hover:bg-surface-alt'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        {loading && <LoadingBoard label="Loading students…" />}
        {!loading && error && <ErrorBanner message={error} onRetry={() => void loadStudents()} />}

        {!loading && !error && data && (
          <>
            {data.items.length === 0 ? (
              <EmptyState
                title="No students match"
                description={
                  filter === 'all' && !activeQuery
                    ? 'No students are enrolled in your course yet.'
                    : 'Try clearing the search or choosing another filter.'
                }
              />
            ) : (
              <ul className="divide-y divide-rule border border-ink bg-paper">
                {data.items.map((student) => (
                  <li
                    key={student.id}
                    className="flex flex-col gap-2 px-4 py-4 sm:flex-row sm:items-start sm:justify-between"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <h2 className="text-base font-bold text-ink">{student.name}</h2>
                        <span className="text-sm font-semibold text-slate-muted">
                          {student.registerNo}
                        </span>
                        <span className="text-xs text-slate-muted">Batch {student.batchYear}</span>
                        {!student.isActive && (
                          <span className="rounded-[2px] bg-rule px-1.5 py-0.5 text-xs font-semibold text-ink">
                            Inactive
                          </span>
                        )}
                      </div>
                      <div className="pt-0.5">{renderAccountStatus(student)}</div>
                    </div>

                    <div className="flex shrink-0 flex-col gap-1 sm:items-end sm:text-right">
                      <p className="text-sm font-semibold text-ink">
                        {student.registeredDrivesCount}{' '}
                        {student.registeredDrivesCount === 1 ? 'drive' : 'drives'} registered
                      </p>
                      {student.selectedDrives.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5 sm:justify-end">
                          {student.selectedDrives.map((sel) => (
                            <span
                              key={sel.driveId}
                              className="inline-flex items-center rounded-[2px] bg-green px-2 py-0.5 text-xs font-semibold text-paper"
                            >
                              Selected: {sel.companyName} — {sel.title}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-slate-muted">No selection yet</p>
                      )}
                    </div>
                  </li>
                ))}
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
