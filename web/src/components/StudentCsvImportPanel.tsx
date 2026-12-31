import { Download, Upload } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ApiError, apiRequest } from '../lib/api';
import { formatCgpa } from '../lib/format';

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

export interface StudentCsvImportPanelProps {
  onImported: (importedCount: number) => Promise<void> | void;
  onError: (message: string) => void;
  onClearFeedback?: () => void;
}

export function StudentCsvImportPanel({
  onImported,
  onError,
  onClearFeedback,
}: StudentCsvImportPanelProps) {
  const { config } = useAuth();
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<CsvPreview | null>(null);
  const [confirmingImport, setConfirmingImport] = useState(false);
  const [busyImport, setBusyImport] = useState(false);

  const handlePreviewCsv = async (event: FormEvent) => {
    event.preventDefault();
    if (!csvFile) return;
    onClearFeedback?.();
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
      onError(err instanceof ApiError ? err.message : 'Could not preview CSV file.');
    } finally {
      setBusyImport(false);
    }
  };

  const handleConfirmImport = async () => {
    if (!csvFile || !preview?.canConfirm) return;
    onClearFeedback?.();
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
      await onImported(res.importedCount);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'CSV import failed.');
    } finally {
      setBusyImport(false);
    }
  };

  return (
    <section className="border border-ink bg-paper">
      <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-5">
        <h2 className="font-board text-lg font-bold text-paper">Import students by CSV</h2>
      </div>
      <div className="space-y-4 px-4 py-5 sm:px-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <p className="text-sm text-slate-muted">
            Required columns:{' '}
            <code>name, email, register_no, course_name, stream, batch_year, arrears</code> (
            <code>stream</code> is <code>aided</code> or <code>unaided</code>; optional{' '}
            <code>cgpa</code> column may be blank or omitted). Up to 2,000 rows and 5 MB per file.
            Review the preview before anything is saved.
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
                CSV preview is enabled, but confirming student imports is disabled in this demo.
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
  );
}
