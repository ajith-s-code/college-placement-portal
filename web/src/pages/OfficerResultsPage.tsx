import { Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useAuth } from '../auth/AuthContext';
import { AppShell } from '../components/AppShell';
import {
  EmptyState,
  ErrorBanner,
  LoadingBoard,
  SuccessBanner,
} from '../components/FeedbackStates';
import { StatusFlap, type BoardStatus } from '../components/StatusFlap';
import { ApiError, apiRequest } from '../lib/api';
import { formatCourseStandalone } from '../lib/courses';

interface DriveOption {
  id: string;
  companyName: string;
  title: string;
  status: string;
}

interface DriveRound {
  id: string;
  roundNo: number;
  name: string;
  isFinal: boolean;
}

interface ApplicantRow {
  applicationId: string;
  registerNo: string;
  name: string;
  departmentName: string;
  departmentStream: 'aided' | 'unaided';
  status: BoardStatus;
}

interface ResultPreview {
  totalRows: number;
  matchedCount: number;
  mismatchCount: number;
  canConfirm: boolean;
  matches: Array<{
    rowNumber: number;
    registerNo: string;
    studentName: string;
    outcome: string;
    currentStatus: string;
    projectedStatus: string;
  }>;
  mismatches: Array<{ rowNumber: number; registerNo: string; outcome: string; reason: string }>;
  missingActiveApplicants: Array<{
    applicationId: string;
    registerNo: string;
    studentName: string;
    currentStatus: string;
  }>;
}

export function OfficerResultsPage({
  subNav,
  heading = 'Results desk',
}: {
  subNav?: ReactNode;
  heading?: string;
} = {}) {
  const { config } = useAuth();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [confirmDeleteApp, setConfirmDeleteApp] = useState<ApplicantRow | null>(null);

  const [drives, setDrives] = useState<DriveOption[]>([]);
  const [selectedDriveId, setSelectedDriveId] = useState('');
  const [rounds, setRounds] = useState<DriveRound[]>([]);
  const [selectedRoundId, setSelectedRoundId] = useState('');
  const [applicants, setApplicants] = useState<ApplicantRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ResultPreview | null>(null);
  const [confirmingSave, setConfirmingSave] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadDrives = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ items: DriveOption[] }>('/api/officer/drives?limit=100');
      setDrives(res.items);
      if (!selectedDriveId && res.items[0]) {
        setSelectedDriveId(res.items[0].id);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load drives.');
    } finally {
      setLoading(false);
    }
  }, [selectedDriveId]);

  const loadDriveDetails = useCallback(async (driveId: string) => {
    if (!driveId) {
      setRounds([]);
      setApplicants([]);
      setSelectedRoundId('');
      return;
    }
    setError(null);
    try {
      const [detailRes, appRes] = await Promise.all([
        apiRequest<{ drive: { rounds: DriveRound[] } }>(`/api/officer/drives/${driveId}`),
        apiRequest<{ items: ApplicantRow[] }>(`/api/officer/drives/${driveId}/applications?limit=100`),
      ]);
      setRounds(detailRes.drive.rounds);
      setApplicants(appRes.items);
      setSelectedRoundId(detailRes.drive.rounds[0]?.id ?? '');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load rounds and applicants.');
    }
  }, []);

  useEffect(() => {
    void loadDrives();
  }, [loadDrives]);

  useEffect(() => {
    setPreview(null);
    setConfirmingSave(false);
    if (selectedDriveId) {
      void loadDriveDetails(selectedDriveId);
    }
  }, [selectedDriveId, loadDriveDetails]);

  const handlePreview = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedDriveId || !selectedRoundId || !csvFile) return;
    setError(null);
    setSuccess(null);
    setPreview(null);
    setConfirmingSave(false);
    setBusy(true);
    try {
      const formData = new FormData();
      formData.append('file', csvFile);
      const res = await apiRequest<ResultPreview>(
        `/api/officer/drives/${selectedDriveId}/rounds/${selectedRoundId}/results/preview`,
        { method: 'POST', body: formData },
      );
      setPreview(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not preview results CSV.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmSave = async () => {
    if (!selectedDriveId || !selectedRoundId || !csvFile || !preview?.canConfirm) return;
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      const formData = new FormData();
      formData.append('file', csvFile);
      const res = await apiRequest<{ savedCount: number }>(
        `/api/officer/drives/${selectedDriveId}/rounds/${selectedRoundId}/results/confirm`,
        { method: 'POST', body: formData },
      );
      setPreview(null);
      setConfirmingSave(false);
      setCsvFile(null);
      if (fileRef.current) fileRef.current.value = '';
      await loadDriveDetails(selectedDriveId);
      setSuccess(`Saved ${res.savedCount} round results.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save results.');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateSingle = async (
    applicationId: string,
    outcome: 'cleared' | 'not_cleared' | 'absent',
  ) => {
    if (!selectedDriveId || !selectedRoundId) return;
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      await apiRequest(
        `/api/officer/drives/${selectedDriveId}/rounds/${selectedRoundId}/results/${applicationId}`,
        { method: 'PUT', body: JSON.stringify({ outcome }) },
      );
      await loadDriveDetails(selectedDriveId);
      setSuccess('Result updated.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update result.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSingle = async (applicationId: string) => {
    if (!selectedDriveId || !selectedRoundId) return;
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      await apiRequest(
        `/api/officer/drives/${selectedDriveId}/rounds/${selectedRoundId}/results/${applicationId}`,
        { method: 'DELETE' },
      );
      await loadDriveDetails(selectedDriveId);
      setConfirmDeleteApp(null);
      setSuccess('Result hidden, status recalculated, and student notified.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove result.');
    } finally {
      setBusy(false);
    }
  };

  const selectedDrive = drives.find((d) => d.id === selectedDriveId) ?? null;
  const resultsAllowed =
    !selectedDrive || selectedDrive.status === 'published' || selectedDrive.status === 'closed';

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="border-b-2 border-ink pb-3">
          <h1 className="text-4xl font-extrabold leading-none text-ink sm:text-5xl">{heading}</h1>
        </div>

        {subNav}

        {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}
        {error && <ErrorBanner message={error} onRetry={() => void loadDrives()} />}

        {loading && <LoadingBoard label="Loading drives…" />}

        {!loading && drives.length === 0 && (
          <EmptyState
            title="No drives yet"
            description="Create a drive and add rounds before uploading results."
          />
        )}

        {!loading && drives.length > 0 && (
          <div className="space-y-6">
            {/* Drive & Round selector */}
            <section className="grid grid-cols-1 gap-4 border border-ink bg-paper px-4 py-4 sm:grid-cols-2 sm:px-5">
              <div>
                <label htmlFor="res-drive" className="block text-sm font-semibold text-ink">
                  Drive
                </label>
                <select
                  id="res-drive"
                  value={selectedDriveId}
                  onChange={(e) => setSelectedDriveId(e.target.value)}
                  className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm text-ink"
                >
                  {drives.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.companyName} — {d.title} ({d.status.charAt(0).toUpperCase() + d.status.slice(1)})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="res-round" className="block text-sm font-semibold text-ink">
                  Round
                </label>
                <select
                  id="res-round"
                  value={selectedRoundId}
                  onChange={(e) => {
                    setSelectedRoundId(e.target.value);
                    setPreview(null);
                    setConfirmingSave(false);
                  }}
                  className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm text-ink"
                >
                  {rounds.length === 0 && <option value="">No rounds configured</option>}
                  {rounds.map((r) => (
                    <option key={r.id} value={r.id}>
                      Round {r.roundNo}: {r.name} {r.isFinal ? '(Final)' : ''}
                    </option>
                  ))}
                </select>
              </div>
            </section>

            {selectedDrive && !resultsAllowed && (
              <div
                role="alert"
                className="border border-ink bg-amber px-4 py-3 text-sm font-semibold text-ink"
              >
                Results can only be managed for published or closed drives (this drive is{' '}
                {selectedDrive.status}).
              </div>
            )}

            {/* 2-step CSV Results Upload */}
            <section className="border border-ink bg-paper">
              <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-5">
                <h2 className="font-board text-lg font-bold text-paper">Upload results by CSV</h2>
              </div>
              <div className="space-y-4 px-4 py-5 sm:px-5">
                <p className="text-sm text-slate-muted">
                  Required columns: <code>register_no, outcome</code> (<code>cleared</code>,{' '}
                  <code>not_cleared</code>, or <code>absent</code>). Preview mismatches and status
                  updates before saving.
                </p>

                <form
                  onSubmit={(e) => void handlePreview(e)}
                  className="flex flex-col gap-3 sm:flex-row sm:items-end"
                >
                  <div className="flex-1">
                    <label htmlFor="results-csv" className="block text-sm font-semibold text-ink">
                      Results CSV file
                    </label>
                    <input
                      ref={fileRef}
                      id="results-csv"
                      type="file"
                      accept=".csv,text/csv"
                      onChange={(e) => {
                        setCsvFile(e.target.files?.[0] ?? null);
                        setPreview(null);
                        setConfirmingSave(false);
                      }}
                      className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busy || !csvFile || !selectedRoundId || !resultsAllowed}
                    className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-1.5 rounded-[2px] border border-ink bg-paper px-4 py-2 text-sm font-semibold text-ink hover:bg-surface-alt disabled:opacity-60"
                  >
                    <Upload className="h-4 w-4" aria-hidden="true" />
                    {busy ? 'Checking…' : 'Preview results'}
                  </button>
                </form>

                {preview && (
                  <div className="space-y-4 border-t border-rule pt-4">
                    <div className="flex flex-wrap gap-3 text-sm font-semibold">
                      <span className="border border-green/40 bg-surface-alt px-3 py-1 text-green">
                        Matched: {preview.matchedCount}
                      </span>
                      <span
                        className={`border px-3 py-1 ${
                          preview.mismatchCount > 0
                            ? 'border-red/40 bg-surface-alt text-red'
                            : 'border-rule bg-surface-alt text-ink'
                        }`}
                      >
                        Mismatches: {preview.mismatchCount}
                      </span>
                      <span className="border border-rule bg-surface-alt px-3 py-1 text-ink">
                        Missing active: {preview.missingActiveApplicants.length}
                      </span>
                    </div>

                    {preview.mismatches.length > 0 && (
                      <div className="overflow-x-auto border border-red/40 border-l-4 border-l-red">
                        <table className="w-full min-w-[420px] text-left text-sm">
                          <thead className="border-b border-rule bg-surface-alt">
                            <tr>
                              <th className="px-3 py-2 font-semibold text-ink">Row</th>
                              <th className="px-3 py-2 font-semibold text-ink">Register no</th>
                              <th className="px-3 py-2 font-semibold text-ink">Reason</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-rule">
                            {preview.mismatches.map((m, i) => (
                              <tr key={i}>
                                <td className="px-3 py-2 font-semibold text-ink">{m.rowNumber}</td>
                                <td className="px-3 py-2 text-ink">{m.registerNo || '—'}</td>
                                <td className="px-3 py-2 text-red">{m.reason}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {preview.matches.length > 0 && (
                      <div className="overflow-x-auto border border-rule">
                        <table className="w-full min-w-[500px] text-left text-sm">
                          <thead className="border-b border-rule bg-surface-alt">
                            <tr>
                              <th className="px-3 py-2 font-semibold text-ink">Register no</th>
                              <th className="px-3 py-2 font-semibold text-ink">Student</th>
                              <th className="px-3 py-2 font-semibold text-ink">Outcome</th>
                              <th className="px-3 py-2 font-semibold text-ink">Status change</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-rule">
                            {preview.matches.map((m) => (
                              <tr key={m.registerNo}>
                                <td className="px-3 py-2 font-semibold text-ink">{m.registerNo}</td>
                                <td className="px-3 py-2 text-ink">{m.studentName}</td>
                                <td className="px-3 py-2 text-ink">{m.outcome}</td>
                                <td className="px-3 py-2 font-semibold text-ink">
                                  {m.currentStatus} → {m.projectedStatus}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {preview.missingActiveApplicants.length > 0 && (
                      <div className="border border-amber bg-surface-alt px-4 py-3">
                        <p className="text-sm font-semibold text-ink">
                          Active applicants not in this file ({preview.missingActiveApplicants.length}):
                        </p>
                        <p className="mt-1 text-sm text-ink">
                          {preview.missingActiveApplicants
                            .map((m) => `${m.registerNo} (${m.studentName})`)
                            .join(', ')}
                        </p>
                      </div>
                    )}

                    {preview.canConfirm && config.demoMode && (
                      <p className="border border-rule bg-surface-alt px-3 py-2 text-sm text-slate-muted">
                        CSV preview is enabled, but confirming results imports is disabled in this
                        demo.
                      </p>
                    )}

                    {preview.canConfirm && !config.demoMode && !confirmingSave && (
                      <button
                        type="button"
                        onClick={() => setConfirmingSave(true)}
                        className="min-h-[42px] rounded-[2px] bg-board px-5 py-2 text-sm font-semibold text-paper hover:bg-ink"
                      >
                        Save {preview.matchedCount} results
                      </button>
                    )}

                    {preview.canConfirm && !config.demoMode && confirmingSave && (
                      <div className="flex flex-col gap-3 border border-amber bg-surface-alt px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                        <p className="text-sm font-semibold text-ink">
                          Save {preview.matchedCount} results and notify affected students?
                        </p>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleConfirmSave()}
                            className="min-h-[38px] rounded-[2px] bg-board px-4 py-1.5 text-sm font-semibold text-paper disabled:opacity-60"
                          >
                            {busy ? 'Saving…' : 'Confirm save'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmingSave(false)}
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

            {/* Individual Corrections */}
            <section className="border border-ink bg-paper">
              <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-5">
                <h2 className="font-board text-lg font-bold text-paper">
                  Individual corrections
                </h2>
              </div>
              {applicants.length === 0 ? (
                <p className="px-4 py-5 text-sm text-slate-muted sm:px-5">
                  No applicants for this drive.
                </p>
              ) : (
                <ul className="divide-y divide-rule">
                  {applicants.map((a) => (
                    <li key={a.applicationId} className="space-y-3 px-4 py-3.5 sm:px-5">
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-ink">
                            {a.registerNo} · {a.name}
                          </p>
                          <p className="text-xs text-slate-muted">
                            {formatCourseStandalone({ name: a.departmentName, stream: a.departmentStream })}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusFlap status={a.status} />
                          {a.status !== 'withdrawn' && selectedRoundId && resultsAllowed && (
                            <>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleUpdateSingle(a.applicationId, 'cleared')}
                                className="min-h-[36px] rounded-[2px] border border-green bg-paper px-2.5 text-xs font-semibold text-green"
                              >
                                Cleared
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleUpdateSingle(a.applicationId, 'not_cleared')}
                                className="min-h-[36px] rounded-[2px] border border-red bg-paper px-2.5 text-xs font-semibold text-red"
                              >
                                Not cleared
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleUpdateSingle(a.applicationId, 'absent')}
                                className="min-h-[36px] rounded-[2px] border border-ink bg-paper px-2.5 text-xs font-semibold text-ink"
                              >
                                Absent
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setConfirmDeleteApp(a)}
                                className="min-h-[36px] rounded-[2px] border border-red bg-paper px-2.5 text-xs font-semibold text-red"
                              >
                                Delete result
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {confirmDeleteApp?.applicationId === a.applicationId && (
                        <div
                          role="alert"
                          className="flex flex-col gap-2 border border-red/40 border-l-4 border-l-red bg-surface-alt px-3 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between"
                        >
                          <p className="text-ink">
                            Delete round result for <strong>{a.name}</strong> ({a.registerNo})? The
                            record stays preserved, their status recalculates, and they will be
                            notified.
                          </p>
                          <div className="flex shrink-0 gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleDeleteSingle(a.applicationId)}
                              className="min-h-[34px] rounded-[2px] bg-red px-3 py-1 text-xs font-semibold text-paper disabled:opacity-60"
                            >
                              Confirm delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteApp(null)}
                              className="min-h-[34px] rounded-[2px] border border-ink bg-paper px-3 py-1 text-xs font-semibold text-ink"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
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
