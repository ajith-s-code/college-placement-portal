import { ArrowLeft, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import {
  EmptyState,
  ErrorBanner,
  LoadingBoard,
  SuccessBanner,
} from '../components/FeedbackStates';
import { ApiError, apiRequest } from '../lib/api';
import { formatDateTime, formatDriveDate } from '../lib/time';

interface DeletedPlacementResponse {
  companies: Array<{ id: string; name: string; website: string | null; deletedAt: string }>;
  drives: Array<{
    id: string;
    title: string;
    companyName: string;
    status: string;
    driveDate: string;
    companyDeleted: boolean;
    deletedAt: string;
  }>;
  rounds: Array<{
    id: string;
    driveId: string;
    driveTitle: string;
    companyName: string;
    roundNo: number;
    name: string;
    isFinal: boolean;
    driveDeleted: boolean;
    deletedAt: string;
  }>;
  results: Array<{
    driveId: string;
    roundId: string;
    applicationId: string;
    driveTitle: string;
    companyName: string;
    roundNo: number;
    roundName: string;
    registerNo: string;
    studentName: string;
    outcome: string;
    deletedAt: string;
  }>;
  prepMaterials: Array<{ id: string; title: string; category: string; deletedAt: string }>;
}

export function OfficerDeletedItemsPage({
  backPath = '/officer',
  subNav,
  heading = 'Deleted items',
}: {
  backPath?: string;
  subNav?: ReactNode;
  heading?: string;
} = {}) {
  const [data, setData] = useState<DeletedPlacementResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const loadDeleted = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<DeletedPlacementResponse>('/api/officer/deleted');
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load deleted items.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDeleted(true);
  }, [loadDeleted]);

  const handleRestore = async (path: string, key: string, fallback: string) => {
    setError(null);
    setSuccess(null);
    setBusyKey(key);
    try {
      const res = await apiRequest<{ message?: string }>(path, { method: 'POST' });
      setConfirmKey(null);
      setSuccess(res.message ?? fallback);
      await loadDeleted(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not restore item.');
    } finally {
      setBusyKey(null);
    }
  };

  const totalCount = data
    ? data.companies.length +
      data.drives.length +
      data.rounds.length +
      data.results.length +
      data.prepMaterials.length
    : 0;

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="border-b-2 border-ink pb-3">
          <h1 className="text-4xl font-extrabold leading-none text-ink sm:text-5xl">{heading}</h1>
          <p className="mt-1.5 text-sm text-slate-muted">
            Restore deleted companies, drives, rounds, results, or preparation materials. Restoring
            never re-sends old alerts.
          </p>
        </div>

        {subNav}

        {!subNav && (
          <Link
            to={backPath}
            className="inline-flex min-h-[38px] items-center gap-1.5 text-sm font-semibold text-board hover:underline underline-offset-2"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back to drives
          </Link>
        )}

        {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}
        {error && <ErrorBanner message={error} onRetry={() => void loadDeleted(true)} />}

        {loading && <LoadingBoard label="Loading deleted items…" />}

        {!loading && data && totalCount === 0 && (
          <EmptyState
            title="No deleted placement items"
            description="Deleted companies, drives, rounds, results, and preparation materials will appear here."
          />
        )}

        {!loading && data && totalCount > 0 && (
          <div className="space-y-6">
            {data.companies.length > 0 && (
              <section className="border border-ink bg-paper">
                <div className="border-b border-ink bg-board px-4 py-2">
                  <h2 className="font-board text-lg font-bold text-paper">
                    Companies ({data.companies.length})
                  </h2>
                </div>
                <ul className="divide-y divide-rule">
                  {data.companies.map((c) => {
                    const key = `company-${c.id}`;
                    return (
                      <li key={key} className="space-y-2 px-4 py-3">
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <div>
                            <p className="text-sm font-bold text-ink">{c.name}</p>
                            <p className="text-xs text-slate-muted">
                              Deleted {formatDateTime(c.deletedAt)}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setConfirmKey(key)}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[2px] border border-ink bg-paper px-3 text-xs font-semibold text-ink hover:bg-surface-alt"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            Restore
                          </button>
                        </div>
                        {confirmKey === key && (
                          <div className="flex flex-col gap-2 border border-amber bg-surface-alt px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between">
                            <p className="text-ink">
                              Restore company <strong>{c.name}</strong>?
                            </p>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                disabled={busyKey === key}
                                onClick={() =>
                                  void handleRestore(
                                    `/api/officer/companies/${c.id}/restore`,
                                    key,
                                    'Company restored.',
                                  )
                                }
                                className="min-h-[34px] rounded-[2px] bg-board px-3 text-xs font-semibold text-paper"
                              >
                                Confirm restore
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmKey(null)}
                                className="min-h-[34px] rounded-[2px] border border-ink bg-paper px-3 text-xs font-semibold text-ink"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {data.drives.length > 0 && (
              <section className="border border-ink bg-paper">
                <div className="border-b border-ink bg-board px-4 py-2">
                  <h2 className="font-board text-lg font-bold text-paper">
                    Drives ({data.drives.length})
                  </h2>
                </div>
                <ul className="divide-y divide-rule">
                  {data.drives.map((d) => {
                    const key = `drive-${d.id}`;
                    return (
                      <li key={key} className="space-y-2 px-4 py-3">
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <div>
                            <p className="text-sm font-bold text-ink">
                              {d.companyName} — {d.title}
                            </p>
                            <p className="text-xs text-slate-muted">
                              {d.status} · Drive {formatDriveDate(d.driveDate)} · Deleted{' '}
                              {formatDateTime(d.deletedAt)}
                              {d.companyDeleted ? ' · Restore company first' : ''}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setConfirmKey(key)}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[2px] border border-ink bg-paper px-3 text-xs font-semibold text-ink hover:bg-surface-alt"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            Restore
                          </button>
                        </div>
                        {confirmKey === key && (
                          <div className="flex flex-col gap-2 border border-amber bg-surface-alt px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between">
                            <p className="text-ink">
                              Restore drive <strong>{d.companyName} — {d.title}</strong>? No old
                              alerts will be sent again.
                            </p>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                disabled={busyKey === key}
                                onClick={() =>
                                  void handleRestore(
                                    `/api/officer/drives/${d.id}/restore`,
                                    key,
                                    'Drive restored.',
                                  )
                                }
                                className="min-h-[34px] rounded-[2px] bg-board px-3 text-xs font-semibold text-paper"
                              >
                                Confirm restore
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmKey(null)}
                                className="min-h-[34px] rounded-[2px] border border-ink bg-paper px-3 text-xs font-semibold text-ink"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {data.rounds.length > 0 && (
              <section className="border border-ink bg-paper">
                <div className="border-b border-ink bg-board px-4 py-2">
                  <h2 className="font-board text-lg font-bold text-paper">
                    Rounds ({data.rounds.length})
                  </h2>
                </div>
                <ul className="divide-y divide-rule">
                  {data.rounds.map((r) => {
                    const key = `round-${r.id}`;
                    return (
                      <li key={key} className="space-y-2 px-4 py-3">
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <div>
                            <p className="text-sm font-bold text-ink">
                              Round {r.roundNo}: {r.name} {r.isFinal ? '(Final)' : ''}
                            </p>
                            <p className="text-xs text-slate-muted">
                              {r.companyName} — {r.driveTitle} · Deleted{' '}
                              {formatDateTime(r.deletedAt)}
                              {r.driveDeleted ? ' · Restore drive first' : ''}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setConfirmKey(key)}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[2px] border border-ink bg-paper px-3 text-xs font-semibold text-ink hover:bg-surface-alt"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            Restore
                          </button>
                        </div>
                        {confirmKey === key && (
                          <div className="flex flex-col gap-2 border border-amber bg-surface-alt px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between">
                            <p className="text-ink">
                              Restore <strong>Round {r.roundNo}: {r.name}</strong>? Statuses will
                              recalculate without sending old alerts.
                            </p>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                disabled={busyKey === key}
                                onClick={() =>
                                  void handleRestore(
                                    `/api/officer/drives/${r.driveId}/rounds/${r.id}/restore`,
                                    key,
                                    'Round restored.',
                                  )
                                }
                                className="min-h-[34px] rounded-[2px] bg-board px-3 text-xs font-semibold text-paper"
                              >
                                Confirm restore
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmKey(null)}
                                className="min-h-[34px] rounded-[2px] border border-ink bg-paper px-3 text-xs font-semibold text-ink"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {data.results.length > 0 && (
              <section className="border border-ink bg-paper">
                <div className="border-b border-ink bg-board px-4 py-2">
                  <h2 className="font-board text-lg font-bold text-paper">
                    Round results ({data.results.length})
                  </h2>
                </div>
                <ul className="divide-y divide-rule">
                  {data.results.map((r) => {
                    const key = `result-${r.driveId}-${r.roundId}-${r.applicationId}`;
                    return (
                      <li key={key} className="space-y-2 px-4 py-3">
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <div>
                            <p className="text-sm font-bold text-ink">
                              {r.registerNo} · {r.studentName} — {r.outcome}
                            </p>
                            <p className="text-xs text-slate-muted">
                              {r.companyName} — {r.driveTitle} · Round {r.roundNo}: {r.roundName} ·
                              Deleted {formatDateTime(r.deletedAt)}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setConfirmKey(key)}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[2px] border border-ink bg-paper px-3 text-xs font-semibold text-ink hover:bg-surface-alt"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            Restore
                          </button>
                        </div>
                        {confirmKey === key && (
                          <div className="flex flex-col gap-2 border border-amber bg-surface-alt px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between">
                            <p className="text-ink">
                              Restore result (<strong>{r.outcome}</strong>) for{' '}
                              <strong>{r.studentName}</strong> ({r.registerNo})? Status will
                              recalculate without sending old alerts.
                            </p>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                disabled={busyKey === key}
                                onClick={() =>
                                  void handleRestore(
                                    `/api/officer/drives/${r.driveId}/rounds/${r.roundId}/results/${r.applicationId}/restore`,
                                    key,
                                    'Result restored.',
                                  )
                                }
                                className="min-h-[34px] rounded-[2px] bg-board px-3 text-xs font-semibold text-paper"
                              >
                                Confirm restore
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmKey(null)}
                                className="min-h-[34px] rounded-[2px] border border-ink bg-paper px-3 text-xs font-semibold text-ink"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {data.prepMaterials.length > 0 && (
              <section className="border border-ink bg-paper">
                <div className="border-b border-ink bg-board px-4 py-2">
                  <h2 className="font-board text-lg font-bold text-paper">
                    Preparation materials ({data.prepMaterials.length})
                  </h2>
                </div>
                <ul className="divide-y divide-rule">
                  {data.prepMaterials.map((m) => {
                    const key = `prep-${m.id}`;
                    return (
                      <li key={key} className="space-y-2 px-4 py-3">
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <div>
                            <p className="text-sm font-bold text-ink">{m.title}</p>
                            <p className="text-xs text-slate-muted">
                              {m.category} · Deleted {formatDateTime(m.deletedAt)}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setConfirmKey(key)}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[2px] border border-ink bg-paper px-3 text-xs font-semibold text-ink hover:bg-surface-alt"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            Restore
                          </button>
                        </div>
                        {confirmKey === key && (
                          <div className="flex flex-col gap-2 border border-amber bg-surface-alt px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between">
                            <p className="text-ink">
                              Restore preparation material <strong>{m.title}</strong>?
                            </p>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                disabled={busyKey === key}
                                onClick={() =>
                                  void handleRestore(
                                    `/api/officer/prep/${m.id}/restore`,
                                    key,
                                    'Preparation material restored.',
                                  )
                                }
                                className="min-h-[34px] rounded-[2px] bg-board px-3 text-xs font-semibold text-paper"
                              >
                                Confirm restore
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmKey(null)}
                                className="min-h-[34px] rounded-[2px] border border-ink bg-paper px-3 text-xs font-semibold text-ink"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
          </div>
        )}
      </div>
    </AppShell>
  );
}
