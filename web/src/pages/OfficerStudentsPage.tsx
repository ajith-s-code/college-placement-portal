import { Download, Search, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useAuth } from '../auth/AuthContext';
import { AppShell } from '../components/AppShell';
import {
  EmptyState,
  ErrorBanner,
  LoadingBoard,
  SuccessBanner,
} from '../components/FeedbackStates';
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

interface CsvPreview {
  totalRows: number;
  validCount: number;
  errorCount: number;
  canConfirm: boolean;
  validRows: Array<{
    rowNumber: number;
    name: string;
    email: string;
    registerNo: string;
    courseName: string;
    stream: 'aided' | 'unaided';
    batchYear: number;
    cgpa: number | null;
    arrears: number;
  }>;
  errors: Array<{ rowNumber: number; field: string; message: string }>;
}

export function OfficerStudentsPage() {
  const { config } = useAuth();
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [data, setData] = useState<PaginatedStudents | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // CSV Import state
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<CsvPreview | null>(null);
  const [confirmingImport, setConfirmingImport] = useState(false);
  const [busyImport, setBusyImport] = useState(false);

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

  const handlePreviewCsv = async (event: FormEvent) => {
    event.preventDefault();
    if (!csvFile) return;
    setError(null);
    setSuccess(null);
    setPreview(null);
    setConfirmingImport(false);
    setBusyImport(true);
    try {
      const formData = new FormData();
      formData.append('file', csvFile);
      const res = await apiRequest<CsvPreview>('/api/officer/students/import/preview', {
        method: 'POST',
        body: formData,
      });
      setPreview(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not preview CSV file.');
    } finally {
      setBusyImport(false);
    }
  };

  const handleConfirmImport = async () => {
    if (!csvFile || !preview?.canConfirm) return;
    setError(null);
    setSuccess(null);
    setBusyImport(true);
    try {
      const formData = new FormData();
      formData.append('file', csvFile);
      const res = await apiRequest<{ importedCount: number }>(
        '/api/officer/students/import/confirm',
        { method: 'POST', body: formData },
      );
      setPreview(null);
      setConfirmingImport(false);
      setCsvFile(null);
      if (fileRef.current) fileRef.current.value = '';
      await loadStudents(false);
      setSuccess(`Imported ${res.importedCount} student accounts.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'CSV import failed.');
    } finally {
      setBusyImport(false);
    }
  };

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

        {/* 2-step CSV Import */}
        <section className="border border-ink bg-paper">
          <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-5">
            <h2 className="font-board text-lg font-bold text-paper">Import students by CSV</h2>
          </div>
          <div className="space-y-4 px-4 py-5 sm:px-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <p className="text-sm text-slate-muted">
                Required columns:{' '}
                <code>name, email, register_no, course_name, stream, batch_year, arrears</code>{' '}
                (<code>stream</code> is <code>aided</code> or <code>unaided</code>; optional{' '}
                <code>cgpa</code> column may be blank or omitted). Up to 2,000 rows and 5 MB per
                file. Review the preview before anything is saved.
              </p>
              <a
                href="/sample_students.csv"
                download="sample_students.csv"
                className="inline-flex min-h-[38px] shrink-0 items-center justify-center gap-1.5 rounded-[2px] border border-ink bg-paper px-3 py-1.5 text-sm font-semibold text-ink hover:bg-surface-alt"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                Download sample CSV
              </a>
            </div>
            <form
              onSubmit={(e) => void handlePreviewCsv(e)}
              className="flex flex-col gap-3 sm:flex-row sm:items-end"
            >
              <div className="flex-1">
                <label htmlFor="student-csv" className="block text-sm font-semibold text-ink">
                  Student CSV file
                </label>
                <input
                  ref={fileRef}
                  id="student-csv"
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => {
                    setCsvFile(e.target.files?.[0] ?? null);
                    setPreview(null);
                    setConfirmingImport(false);
                  }}
                  className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={busyImport || !csvFile}
                className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-1.5 rounded-[2px] border border-ink bg-paper px-4 py-2 text-sm font-semibold text-ink hover:bg-surface-alt disabled:opacity-60"
              >
                <Upload className="h-4 w-4" aria-hidden="true" />
                {busyImport ? 'Checking…' : 'Preview CSV'}
              </button>
            </form>

            {preview && (
              <div className="space-y-4 border-t border-rule pt-4">
                <div className="flex flex-wrap gap-3 text-sm font-semibold">
                  <span className="border border-rule bg-surface-alt px-3 py-1 text-ink">
                    Total: {preview.totalRows}
                  </span>
                  <span className="border border-green/40 bg-surface-alt px-3 py-1 text-green">
                    Valid: {preview.validCount}
                  </span>
                  <span
                    className={`border px-3 py-1 ${
                      preview.errorCount > 0
                        ? 'border-red/40 bg-surface-alt text-red'
                        : 'border-rule bg-surface-alt text-ink'
                    }`}
                  >
                    Errors: {preview.errorCount}
                  </span>
                </div>

                {preview.errors.length > 0 && (
                  <div className="overflow-x-auto border border-red/40 border-l-4 border-l-red bg-paper">
                    <table className="w-full min-w-[420px] text-left text-sm">
                      <thead className="border-b border-rule bg-surface-alt">
                        <tr>
                          <th className="px-3 py-2 font-semibold text-ink">Row</th>
                          <th className="px-3 py-2 font-semibold text-ink">Field</th>
                          <th className="px-3 py-2 font-semibold text-ink">Problem</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-rule">
                        {preview.errors.map((err, idx) => (
                          <tr key={idx}>
                            <td className="px-3 py-2 font-semibold text-ink">{err.rowNumber}</td>
                            <td className="px-3 py-2 text-slate-muted">{err.field}</td>
                            <td className="px-3 py-2 text-red">{err.message}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {preview.validRows.length > 0 && (
                  <div className="overflow-x-auto border border-rule">
                    <table className="w-full min-w-[560px] text-left text-sm">
                      <thead className="border-b border-rule bg-surface-alt">
                        <tr>
                          <th className="px-3 py-2 font-semibold text-ink">Register no</th>
                          <th className="px-3 py-2 font-semibold text-ink">Name</th>
                          <th className="px-3 py-2 font-semibold text-ink">Course</th>
                          <th className="px-3 py-2 font-semibold text-ink">Batch</th>
                          <th className="px-3 py-2 font-semibold text-ink">CGPA</th>
                          <th className="px-3 py-2 font-semibold text-ink">Arrears</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-rule">
                        {preview.validRows.map((row) => (
                          <tr key={row.registerNo}>
                            <td className="px-3 py-2 font-semibold text-ink">{row.registerNo}</td>
                            <td className="px-3 py-2 text-ink">{row.name}</td>
                            <td className="px-3 py-2 text-ink">
                              {row.courseName} ({row.stream === 'aided' ? 'Aided' : 'Unaided'})
                            </td>
                            <td className="px-3 py-2 text-ink">{row.batchYear}</td>
                            <td className="px-3 py-2 text-ink">{formatCgpa(row.cgpa)}</td>
                            <td className="px-3 py-2 text-ink">{row.arrears}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {preview.canConfirm && config.demoMode && (
                  <p className="border border-rule bg-surface-alt px-3 py-2 text-sm text-slate-muted">
                    CSV preview is enabled, but confirming student imports is disabled in this
                    demo.
                  </p>
                )}

                {preview.canConfirm && !config.demoMode && !confirmingImport && (
                  <button
                    type="button"
                    onClick={() => setConfirmingImport(true)}
                    className="min-h-[42px] rounded-[2px] bg-board px-5 py-2 text-sm font-semibold text-paper hover:bg-ink"
                  >
                    Import {preview.validCount} {preview.validCount === 1 ? 'student' : 'students'}
                  </button>
                )}

                {preview.canConfirm && !config.demoMode && confirmingImport && (
                  <div className="flex flex-col gap-3 border border-amber bg-surface-alt px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-sm font-semibold text-ink">
                      Create {preview.validCount} student{' '}
                      {preview.validCount === 1 ? 'account' : 'accounts'} and send activation links?
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busyImport}
                        onClick={() => void handleConfirmImport()}
                        className="min-h-[38px] rounded-[2px] bg-board px-4 py-1.5 text-sm font-semibold text-paper disabled:opacity-60"
                      >
                        {busyImport ? 'Importing…' : 'Confirm import'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmingImport(false)}
                        className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3 py-1.5 text-sm font-semibold text-ink"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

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
