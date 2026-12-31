import { Download, Search } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { AppShell } from '../components/AppShell';
import {
  EmptyState,
  ErrorBanner,
  LoadingBoard,
  SuccessBanner,
} from '../components/FeedbackStates';
import { StudentCsvImportPanel } from '../components/StudentCsvImportPanel';
import { ApiError, apiRequest } from '../lib/api';
import { formatCourseStandalone } from '../lib/courses';
import { formatCgpa } from '../lib/format';

interface StudentRow {
  id: string;
  name: string;
  email: string;
  registerNo: string;
  departmentName: string;
  departmentStream: 'aided' | 'unaided';
  batchYear: number;
  cgpa: number | null;
  arrears: number;
  isActive: boolean;
  activatedAt: string | null;
  resumeFileId: string | null;
}

interface PaginatedStudents {
  items: StudentRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export function OfficerStudentsPage() {
  const [data, setData] = useState<PaginatedStudents | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadStudents = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true);
    setError(null);
    const params = new URLSearchParams({ page: String(page), limit: '20' });
    if (activeQuery) params.set('q', activeQuery);
    try {
      const res = await apiRequest<PaginatedStudents>(`/api/officer/students?${params.toString()}`);
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load students.');
    } finally {
      setLoading(false);
    }
  }, [page, activeQuery]);

  useEffect(() => {
    void loadStudents(true);
  }, [loadStudents]);

  const handleSearch = (event: FormEvent) => {
    event.preventDefault();
    setPage(1);
    setActiveQuery(searchInput.trim());
  };

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="border-b-2 border-ink pb-3">
          <h1 className="text-4xl font-extrabold leading-none text-ink sm:text-5xl">Students</h1>
        </div>

        {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}
        {error && <ErrorBanner message={error} onRetry={() => void loadStudents(true)} />}

        {/* Shared 2-step CSV Import */}
        <StudentCsvImportPanel
          onClearFeedback={() => {
            setError(null);
            setSuccess(null);
          }}
          onError={(msg) => setError(msg)}
          onImported={async (count) => {
            await loadStudents(false);
            setSuccess(`Imported ${count} student accounts.`);
          }}
        />

        {/* Search & Student Directory */}
        <form onSubmit={handleSearch} className="flex gap-2">
          <label htmlFor="student-search" className="sr-only">
            Search students
          </label>
          <div className="relative flex-1 sm:max-w-xs">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-slate-muted"
              aria-hidden="true"
            />
            <input
              id="student-search"
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Name, email, or register no…"
              className="block min-h-[40px] w-full rounded-[2px] border border-ink/40 bg-paper py-1.5 pr-3 pl-8 text-sm text-ink"
            />
          </div>
          <button
            type="submit"
            className="min-h-[40px] rounded-[2px] border border-ink bg-paper px-3.5 py-1.5 text-sm font-semibold text-ink"
          >
            Search
          </button>
        </form>

        {loading && <LoadingBoard label="Loading students…" />}
        {!loading && data && data.items.length === 0 && (
          <EmptyState
            title="No students found"
            description="Import students using the CSV tool above or try another search."
          />
        )}
        {!loading && data && data.items.length > 0 && (
          <>
            <div className="border border-ink bg-paper">
              <div
                aria-hidden="true"
                className="font-board hidden grid-cols-[1fr_13rem_8rem_6.5rem] gap-4 border-b border-ink bg-board px-4 py-2.5 text-base font-bold text-paper md:grid"
              >
                <span>Student</span>
                <span>Course / batch</span>
                <span>Academics</span>
                <span className="text-right">Resume</span>
              </div>
              <ul className="divide-y divide-rule">
                {data.items.map((s) => (
                  <li
                    key={s.id}
                    className="flex flex-col gap-2 px-4 py-3.5 md:grid md:grid-cols-[1fr_13rem_8rem_6.5rem] md:items-center md:gap-4"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-ink">
                        {s.registerNo} · {s.name}
                      </p>
                      <p className="break-all text-xs text-slate-muted">
                        {s.email} {!s.activatedAt && '· Pending activation'}
                      </p>
                    </div>
                    <p className="text-sm font-semibold text-ink">
                      {formatCourseStandalone({ name: s.departmentName, stream: s.departmentStream })}{' '}
                      · {s.batchYear}
                    </p>
                    <p className="text-sm text-ink">
                      {formatCgpa(s.cgpa)} · {s.arrears} arr.
                    </p>
                    <div className="md:flex md:justify-end">
                      {s.resumeFileId ? (
                        <a
                          href={`/api/files/${s.resumeFileId}`}
                          download
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-[2px] border border-ink bg-paper px-2.5 text-xs font-semibold text-ink"
                        >
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                          PDF
                        </a>
                      ) : (
                        <span className="text-xs text-slate-muted">None</span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>

            {data.pagination.totalPages > 1 && (
              <div className="flex items-center justify-between gap-3">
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
