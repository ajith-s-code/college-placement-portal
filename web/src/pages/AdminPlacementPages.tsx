import { Plus } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { AppShell } from '../components/AppShell';
import {
  DepartmentStreamPicker,
  type DepartmentOption,
} from '../components/DepartmentStreamPicker';
import {
  EmptyState,
  ErrorBanner,
  LoadingBoard,
  SuccessBanner,
} from '../components/FeedbackStates';
import { StatusFlap, type BoardStatus } from '../components/StatusFlap';
import { SuperAdminPlacementNav } from '../components/SuperAdminPlacementNav';
import { ApiError, apiRequest } from '../lib/api';
import { formatCourseStandalone } from '../lib/courses';
import { formatDateTime, formatDriveDate } from '../lib/time';

interface CompanyItem {
  id: string;
  name: string;
  website: string | null;
  driveCount: number;
}

interface DriveItem {
  id: string;
  companyId: string;
  companyName: string;
  title: string;
  location: string | null;
  packageDetails: string | null;
  driveDate: string;
  deadline: string;
  maxArrears: number | null;
  status: string;
  applicationCount: number;
}

interface RoundItem {
  id: string;
  roundNo: number;
  name: string;
  isFinal: boolean;
}

interface ApplicationItem {
  applicationId: string;
  studentName: string;
  registerNo: string;
  status: BoardStatus;
}

interface PrepItem {
  id: string;
  title: string;
  category: 'aptitude' | 'technical' | 'interview';
  contentUrl: string;
  isFile: boolean;
  isAllCourses: boolean;
  departments: Array<{ id: number; name: string; stream: 'aided' | 'unaided' }>;
}

interface Paginated<T> {
  items: T[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export function AdminDrivesPage() {
  const [drives, setDrives] = useState<DriveItem[]>([]);
  const [companies, setCompanies] = useState<CompanyItem[]>([]);
  const [expandedDriveId, setExpandedDriveId] = useState<string | null>(null);
  const [roundsByDrive, setRoundsByDrive] = useState<Record<string, RoundItem[]>>({});
  const [newRoundName, setNewRoundName] = useState('');
  const [newRoundFinal, setNewRoundFinal] = useState(false);

  const [newCompanyId, setNewCompanyId] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newDriveDate, setNewDriveDate] = useState('2027-02-20');
  const [newDeadline, setNewDeadline] = useState('2027-02-10T17:00');
  const [newLocation, setNewLocation] = useState('');

  const [confirmDeleteDriveId, setConfirmDeleteDriveId] = useState<string | null>(null);
  const [confirmDeleteRound, setConfirmDeleteRound] = useState<{
    driveId: string;
    round: RoundItem;
  } | null>(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [drivesRes, compsRes] = await Promise.all([
        apiRequest<Paginated<DriveItem>>('/api/officer/drives?page=1&limit=100'),
        apiRequest<Paginated<CompanyItem>>('/api/officer/companies?page=1&limit=100'),
      ]);
      setDrives(drivesRes.items);
      setCompanies(compsRes.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load drives.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const loadRounds = async (driveId: string) => {
    const res = await apiRequest<{ drive: { rounds: RoundItem[] } }>(`/api/officer/drives/${driveId}`);
    setRoundsByDrive((prev) => ({ ...prev, [driveId]: res.drive.rounds }));
  };

  const handleCreateDrive = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      await apiRequest('/api/officer/drives', {
        method: 'POST',
        body: JSON.stringify({
          companyId: newCompanyId,
          title: newTitle.trim(),
          driveDate: newDriveDate,
          deadline: new Date(newDeadline).toISOString(),
          location: newLocation.trim() || null,
          departmentIds: [],
          batchYears: [],
        }),
      });
      setNewTitle('');
      setNewLocation('');
      await loadData();
      setSuccess('Draft drive created.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create drive.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteDrive = async (drive: DriveItem) => {
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      const res = await apiRequest<{ message: string }>(`/api/super-admin/drives/${drive.id}`, {
        method: 'DELETE',
      });
      setConfirmDeleteDriveId(null);
      await loadData();
      setSuccess(res.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete drive.');
    } finally {
      setSaving(false);
    }
  };

  const handleAddRound = async (driveId: string) => {
    if (!newRoundName.trim()) return;
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      const existing = roundsByDrive[driveId] ?? [];
      const nextNo = existing.length > 0 ? Math.max(...existing.map((r) => r.roundNo)) + 1 : 1;
      const payloadRounds = [
        ...existing.map((r) => ({
          roundNo: r.roundNo,
          name: r.name,
          isFinal: newRoundFinal ? false : r.isFinal,
        })),
        { roundNo: nextNo, name: newRoundName.trim(), isFinal: newRoundFinal },
      ];
      await apiRequest(`/api/officer/drives/${driveId}/rounds`, {
        method: 'PUT',
        body: JSON.stringify({ rounds: payloadRounds }),
      });
      setNewRoundName('');
      setNewRoundFinal(false);
      await loadRounds(driveId);
      setSuccess('Round added.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add round.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteRound = async (driveId: string, round: RoundItem) => {
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      await apiRequest(`/api/super-admin/drives/${driveId}/rounds/${round.id}`, {
        method: 'DELETE',
      });
      setConfirmDeleteRound(null);
      await loadRounds(driveId);
      setSuccess(`Round "${round.name}" deleted.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete round.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="border-b-2 border-ink pb-3">
          <h1 className="text-4xl font-extrabold leading-none text-ink sm:text-5xl">Placement</h1>
          <p className="mt-1.5 text-sm text-slate-muted">
            Manage drives, rounds, companies, results, and preparation materials.
          </p>
        </div>

        <SuperAdminPlacementNav />

        {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}
        {error && <ErrorBanner message={error} onRetry={() => void loadData()} />}

        <form
          onSubmit={(e) => void handleCreateDrive(e)}
          className="space-y-4 border border-ink bg-paper p-4"
        >
          <h2 className="text-xl font-bold text-ink">Create draft drive</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Company</span>
              <select
                required
                value={newCompanyId}
                onChange={(e) => setNewCompanyId(e.target.value)}
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
              >
                <option value="">Select…</option>
                {companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Role title</span>
              <input
                type="text"
                required
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Drive date</span>
              <input
                type="date"
                required
                value={newDriveDate}
                onChange={(e) => setNewDriveDate(e.target.value)}
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Deadline</span>
              <input
                type="datetime-local"
                required
                value={newDeadline}
                onChange={(e) => setNewDeadline(e.target.value)}
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Location</span>
              <input
                type="text"
                value={newLocation}
                onChange={(e) => setNewLocation(e.target.value)}
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
              />
            </label>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-[2px] bg-board px-4 py-2 text-sm font-semibold text-paper hover:bg-ink disabled:opacity-60"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Create drive
          </button>
        </form>

        {loading && <LoadingBoard label="Loading drives…" />}
        {!loading && drives.length === 0 && (
          <EmptyState title="No drives yet" description="Create a draft drive above." />
        )}
        {!loading && drives.length > 0 && (
          <ul className="divide-y divide-rule border border-ink bg-paper">
            {drives.map((drive) => {
              const isExpanded = expandedDriveId === drive.id;
              const rounds = roundsByDrive[drive.id] ?? [];
              return (
                <li key={drive.id} className="space-y-3 px-4 py-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusFlap
                          status={
                            drive.status === 'published'
                              ? 'open'
                              : drive.status === 'cancelled'
                                ? 'cancelled'
                                : 'closed'
                          }
                        />
                        <h3 className="text-base font-bold text-ink">
                          {drive.companyName} — {drive.title}
                        </h3>
                      </div>
                      <p className="text-sm text-slate-muted">
                        Closes {formatDateTime(drive.deadline)} · Drive{' '}
                        {formatDriveDate(drive.driveDate)} · {drive.applicationCount} registered
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (isExpanded) {
                            setExpandedDriveId(null);
                          } else {
                            setExpandedDriveId(drive.id);
                            void loadRounds(drive.id);
                          }
                        }}
                        className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3 py-1 text-sm font-semibold text-ink hover:bg-surface-alt"
                      >
                        {isExpanded ? 'Hide rounds' : 'Manage rounds'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteDriveId(drive.id)}
                        className="min-h-[38px] rounded-[2px] border border-red bg-paper px-3 py-1 text-sm font-semibold text-red hover:bg-surface-alt"
                      >
                        Delete
                      </button>
                    </div>
                  </div>

                  {confirmDeleteDriveId === drive.id && (
                    <div className="flex flex-col gap-3 border border-red/40 border-l-4 border-l-red bg-surface-alt px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <p className="text-sm text-ink">
                        Delete drive <strong>{drive.companyName} — {drive.title}</strong>? It will be
                        hidden from normal lists, past applications and results remain intact
                        {drive.status === 'published'
                          ? `, and ${drive.applicationCount} registered student(s) will be notified.`
                          : '.'}
                      </p>
                      <div className="flex shrink-0 gap-2">
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleDeleteDrive(drive)}
                          className="min-h-[38px] rounded-[2px] bg-red px-3 py-1 text-sm font-semibold text-paper disabled:opacity-60"
                        >
                          Confirm delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteDriveId(null)}
                          className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3 py-1 text-sm font-semibold text-ink"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  {isExpanded && (
                    <div className="space-y-3 border-t border-rule pt-3">
                      <h4 className="text-sm font-bold text-ink">Rounds</h4>
                      {rounds.length === 0 ? (
                        <p className="text-xs text-slate-muted">No rounds added yet.</p>
                      ) : (
                        <ul className="divide-y divide-rule border border-rule">
                          {rounds.map((r) => (
                            <li
                              key={r.id}
                              className="flex flex-col gap-2 px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between"
                            >
                              <span>
                                Round {r.roundNo}: <strong>{r.name}</strong>
                                {r.isFinal ? ' (Final)' : ''}
                              </span>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteRound({ driveId: drive.id, round: r })}
                                className="min-h-[34px] w-fit rounded-[2px] border border-red bg-paper px-2.5 py-0.5 text-xs font-semibold text-red"
                              >
                                Delete round
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}

                      {confirmDeleteRound && confirmDeleteRound.driveId === drive.id && (
                        <div className="flex flex-col gap-2 border border-red/40 border-l-4 border-l-red bg-surface-alt px-3 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between">
                          <p>
                            Delete <strong>Round {confirmDeleteRound.round.roundNo}: {confirmDeleteRound.round.name}</strong>?
                            Its results will be hidden and student statuses recalculated.
                          </p>
                          <div className="flex shrink-0 gap-2">
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() =>
                                void handleDeleteRound(drive.id, confirmDeleteRound.round)
                              }
                              className="min-h-[34px] rounded-[2px] bg-red px-3 py-1 text-xs font-semibold text-paper"
                            >
                              Confirm delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteRound(null)}
                              className="min-h-[34px] rounded-[2px] border border-ink bg-paper px-3 py-1 text-xs font-semibold text-ink"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <input
                          type="text"
                          value={newRoundName}
                          onChange={(e) => setNewRoundName(e.target.value)}
                          placeholder="New round name"
                          className="min-h-[38px] flex-1 rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
                        />
                        <label className="flex items-center gap-1.5 text-sm text-ink">
                          <input
                            type="checkbox"
                            checked={newRoundFinal}
                            onChange={(e) => setNewRoundFinal(e.target.checked)}
                          />
                          Final round
                        </label>
                        <button
                          type="button"
                          disabled={saving || !newRoundName.trim()}
                          onClick={() => void handleAddRound(drive.id)}
                          className="min-h-[38px] rounded-[2px] bg-board px-3.5 py-1 text-sm font-semibold text-paper disabled:opacity-60"
                        >
                          Add round
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </AppShell>
  );
}

export function AdminCompaniesPage() {
  const [items, setItems] = useState<CompanyItem[]>([]);
  const [newName, setNewName] = useState('');
  const [newWebsite, setNewWebsite] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadCompanies = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<Paginated<CompanyItem>>(
        '/api/officer/companies?page=1&limit=100',
      );
      setItems(res.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load companies.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCompanies();
  }, [loadCompanies]);

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      await apiRequest('/api/officer/companies', {
        method: 'POST',
        body: JSON.stringify({
          name: newName.trim(),
          website: newWebsite.trim() || null,
        }),
      });
      setNewName('');
      setNewWebsite('');
      await loadCompanies();
      setSuccess('Company added.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add company.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (company: CompanyItem) => {
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      await apiRequest(`/api/super-admin/companies/${company.id}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      await loadCompanies();
      setSuccess(`Company "${company.name}" deleted.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete company.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="border-b-2 border-ink pb-3">
          <h1 className="text-4xl font-extrabold leading-none text-ink sm:text-5xl">Placement</h1>
          <p className="mt-1.5 text-sm text-slate-muted">Manage companies across the portal.</p>
        </div>

        <SuperAdminPlacementNav />

        {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}
        {error && <ErrorBanner message={error} onRetry={() => void loadCompanies()} />}

        <form
          onSubmit={(e) => void handleCreate(e)}
          className="space-y-4 border border-ink bg-paper p-4"
        >
          <h2 className="text-xl font-bold text-ink">Add company</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Company name</span>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Website (https://)</span>
              <input
                type="url"
                value={newWebsite}
                onChange={(e) => setNewWebsite(e.target.value)}
                placeholder="https://example.com"
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
              />
            </label>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="min-h-[42px] rounded-[2px] bg-board px-4 py-2 text-sm font-semibold text-paper hover:bg-ink disabled:opacity-60"
          >
            Add company
          </button>
        </form>

        {loading && <LoadingBoard label="Loading companies…" />}
        {!loading && items.length === 0 && (
          <EmptyState title="No companies yet" description="Add a company above." />
        )}
        {!loading && items.length > 0 && (
          <ul className="divide-y divide-rule border border-ink bg-paper">
            {items.map((c) => (
              <li key={c.id} className="space-y-3 px-4 py-3.5">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h3 className="text-base font-bold text-ink">{c.name}</h3>
                    <p className="text-sm text-slate-muted">
                      {c.driveCount} active {c.driveCount === 1 ? 'drive' : 'drives'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(c.id)}
                    className="min-h-[38px] w-fit rounded-[2px] border border-red bg-paper px-3 py-1 text-sm font-semibold text-red hover:bg-surface-alt"
                  >
                    Delete
                  </button>
                </div>

                {confirmDeleteId === c.id && (
                  <div className="flex flex-col gap-3 border border-red/40 border-l-4 border-l-red bg-surface-alt px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-sm text-ink">
                      Delete company <strong>{c.name}</strong>? Deletion is blocked if active drives
                      still belong to it. Past history remains intact.
                    </p>
                    <div className="flex shrink-0 gap-2">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleDelete(c)}
                        className="min-h-[38px] rounded-[2px] bg-red px-3 py-1 text-sm font-semibold text-paper disabled:opacity-60"
                      >
                        Confirm delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3 py-1 text-sm font-semibold text-ink"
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
      </div>
    </AppShell>
  );
}

export function AdminResultsPage() {
  const [drives, setDrives] = useState<DriveItem[]>([]);
  const [driveId, setDriveId] = useState('');
  const [rounds, setRounds] = useState<RoundItem[]>([]);
  const [roundId, setRoundId] = useState('');
  const [apps, setApps] = useState<ApplicationItem[]>([]);
  const [confirmDeleteApp, setConfirmDeleteApp] = useState<ApplicationItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    void apiRequest<Paginated<DriveItem>>('/api/officer/drives?page=1&limit=100')
      .then((res) => {
        setDrives(res.items);
        if (res.items[0]) setDriveId(res.items[0].id);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load drives.'));
  }, []);

  useEffect(() => {
    if (!driveId) return;
    void Promise.all([
      apiRequest<{ drive: { rounds: RoundItem[] } }>(`/api/officer/drives/${driveId}`),
      apiRequest<Paginated<ApplicationItem>>(`/api/officer/drives/${driveId}/applications?page=1&limit=100`),
    ])
      .then(([dRes, aRes]) => {
        setRounds(dRes.drive.rounds);
        setRoundId(dRes.drive.rounds[0]?.id ?? '');
        setApps(aRes.items);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load results.'));
  }, [driveId]);

  const handleSetResult = async (appId: string, outcome: 'cleared' | 'not_cleared' | 'absent') => {
    if (!driveId || !roundId) return;
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      await apiRequest(`/api/officer/drives/${driveId}/rounds/${roundId}/results/${appId}`, {
        method: 'PUT',
        body: JSON.stringify({ outcome }),
      });
      const aRes = await apiRequest<Paginated<ApplicationItem>>(
        `/api/officer/drives/${driveId}/applications?page=1&limit=100`,
      );
      setApps(aRes.items);
      setSuccess('Result saved and student status recalculated.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update result.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteResult = async (app: ApplicationItem) => {
    if (!driveId || !roundId) return;
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      await apiRequest(`/api/officer/drives/${driveId}/rounds/${roundId}/results/${app.applicationId}`, {
        method: 'DELETE',
      });
      setConfirmDeleteApp(null);
      const aRes = await apiRequest<Paginated<ApplicationItem>>(
        `/api/officer/drives/${driveId}/applications?page=1&limit=100`,
      );
      setApps(aRes.items);
      setSuccess('Result hidden, status recalculated, and student notified.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete result.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="border-b-2 border-ink pb-3">
          <h1 className="text-4xl font-extrabold leading-none text-ink sm:text-5xl">Placement</h1>
          <p className="mt-1.5 text-sm text-slate-muted">Update or remove round results.</p>
        </div>

        <SuperAdminPlacementNav />

        {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}
        {error && <ErrorBanner message={error} />}

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1">
            <span className="text-sm font-semibold text-ink">Drive</span>
            <select
              value={driveId}
              onChange={(e) => setDriveId(e.target.value)}
              className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
            >
              {drives.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.companyName} — {d.title}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-sm font-semibold text-ink">Round</span>
            <select
              value={roundId}
              onChange={(e) => setRoundId(e.target.value)}
              className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
            >
              {rounds.map((r) => (
                <option key={r.id} value={r.id}>
                  Round {r.roundNo}: {r.name}
                  {r.isFinal ? ' (Final)' : ''}
                </option>
              ))}
            </select>
          </label>
        </div>

        {apps.length === 0 ? (
          <EmptyState
            title="No applicants yet"
            description="Students registered for this drive appear here."
          />
        ) : (
          <ul className="divide-y divide-rule border border-ink bg-paper">
            {apps.map((app) => (
              <li key={app.applicationId} className="space-y-3 px-4 py-3.5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="text-base font-bold text-ink">
                      {app.studentName}{' '}
                      <span className="text-sm font-normal text-slate-muted">({app.registerNo})</span>
                    </p>
                    <StatusFlap status={app.status} className="mt-1" />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={saving || !roundId}
                      onClick={() => void handleSetResult(app.applicationId, 'cleared')}
                      className="min-h-[36px] rounded-[2px] border border-green bg-paper px-2.5 text-xs font-semibold text-green"
                    >
                      Cleared
                    </button>
                    <button
                      type="button"
                      disabled={saving || !roundId}
                      onClick={() => void handleSetResult(app.applicationId, 'not_cleared')}
                      className="min-h-[36px] rounded-[2px] border border-ink bg-paper px-2.5 text-xs font-semibold text-ink"
                    >
                      Not cleared
                    </button>
                    <button
                      type="button"
                      disabled={saving || !roundId}
                      onClick={() => void handleSetResult(app.applicationId, 'absent')}
                      className="min-h-[36px] rounded-[2px] border border-ink bg-paper px-2.5 text-xs font-semibold text-ink"
                    >
                      Absent
                    </button>
                    <button
                      type="button"
                      disabled={saving || !roundId}
                      onClick={() => setConfirmDeleteApp(app)}
                      className="min-h-[36px] rounded-[2px] border border-red bg-paper px-2.5 text-xs font-semibold text-red"
                    >
                      Delete result
                    </button>
                  </div>
                </div>

                {confirmDeleteApp?.applicationId === app.applicationId && (
                  <div className="flex flex-col gap-2 border border-red/40 border-l-4 border-l-red bg-surface-alt px-3 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between">
                    <p>
                      Delete round result for <strong>{app.studentName}</strong> ({app.registerNo})?
                      The record stays preserved, their status recalculates, and they will be
                      notified.
                    </p>
                    <div className="flex shrink-0 gap-2">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleDeleteResult(app)}
                        className="min-h-[34px] rounded-[2px] bg-red px-3 py-1 text-xs font-semibold text-paper"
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
      </div>
    </AppShell>
  );
}

function formatPrepCourses(item: PrepItem): string {
  if (item.isAllCourses) return 'All courses';
  if (item.departments.length === 0) return 'Selected courses';
  const names = item.departments.map((d) => formatCourseStandalone(d));
  if (names.length <= 3) return names.join(', ');
  return `${names.slice(0, 3).join(', ')} +${names.length - 3} more`;
}

export function AdminPrepPage() {
  const [items, setItems] = useState<PrepItem[]>([]);
  const [departments, setDepartments] = useState<DepartmentOption[]>([]);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<'aptitude' | 'technical' | 'interview'>('aptitude');
  const [contentUrl, setContentUrl] = useState('');
  const [isAllCourses, setIsAllCourses] = useState(true);
  const [selectedDeptIds, setSelectedDeptIds] = useState<number[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editCategory, setEditCategory] = useState<'aptitude' | 'technical' | 'interview'>(
    'aptitude',
  );
  const [editUrl, setEditUrl] = useState('');
  const [editIsFile, setEditIsFile] = useState(false);
  const [editAllCourses, setEditAllCourses] = useState(true);
  const [editDeptIds, setEditDeptIds] = useState<number[]>([]);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadPrep = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [prepRes, deptRes] = await Promise.all([
        apiRequest<Paginated<PrepItem>>('/api/prep?page=1&limit=100'),
        apiRequest<{ items: DepartmentOption[] }>('/api/officer/departments'),
      ]);
      setItems(prepRes.items);
      setDepartments(deptRes.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load preparation materials.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPrep();
  }, [loadPrep]);

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSuccess(null);
    if (!isAllCourses && selectedDeptIds.length === 0) {
      setError('Select at least one course, or choose All courses.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest('/api/prep', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          category,
          contentUrl: contentUrl.trim(),
          isAllCourses,
          departmentIds: isAllCourses ? [] : selectedDeptIds,
        }),
      });
      setTitle('');
      setContentUrl('');
      setIsAllCourses(true);
      setSelectedDeptIds([]);
      await loadPrep();
      setSuccess('Preparation material added.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add material.');
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (item: PrepItem) => {
    setConfirmDeleteId(null);
    setEditingId(item.id);
    setEditTitle(item.title);
    setEditCategory(item.category);
    setEditUrl(item.isFile ? '' : item.contentUrl);
    setEditIsFile(item.isFile);
    setEditAllCourses(item.isAllCourses);
    setEditDeptIds(item.departments.map((d) => d.id));
  };

  const handleSaveEdit = async (id: string) => {
    setError(null);
    setSuccess(null);
    if (!editAllCourses && editDeptIds.length === 0) {
      setError('Select at least one course, or choose All courses.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest(`/api/prep/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: editTitle.trim(),
          category: editCategory,
          ...(editIsFile ? {} : { contentUrl: editUrl.trim() }),
          isAllCourses: editAllCourses,
          departmentIds: editAllCourses ? [] : editDeptIds,
        }),
      });
      setEditingId(null);
      await loadPrep();
      setSuccess('Preparation material updated.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update material.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: PrepItem) => {
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      await apiRequest(`/api/prep/${item.id}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      await loadPrep();
      setSuccess(`"${item.title}" deleted.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete material.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="border-b-2 border-ink pb-3">
          <h1 className="text-4xl font-extrabold leading-none text-ink sm:text-5xl">Placement</h1>
          <p className="mt-1.5 text-sm text-slate-muted">
            Manage preparation resources for all courses or selected courses.
          </p>
        </div>

        <SuperAdminPlacementNav />

        {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}
        {error && <ErrorBanner message={error} onRetry={() => void loadPrep()} />}

        <form
          onSubmit={(e) => void handleCreate(e)}
          className="space-y-4 border border-ink bg-paper p-4"
        >
          <h2 className="text-xl font-bold text-ink">Add preparation link</h2>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Title</span>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Category</span>
              <select
                value={category}
                onChange={(e) =>
                  setCategory(e.target.value as 'aptitude' | 'technical' | 'interview')
                }
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
              >
                <option value="aptitude">Aptitude</option>
                <option value="technical">Technical</option>
                <option value="interview">Interview</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Link (https://)</span>
              <input
                type="url"
                required
                value={contentUrl}
                onChange={(e) => setContentUrl(e.target.value)}
                placeholder="https://example.edu/prep"
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
              />
            </label>
          </div>

          <div className="space-y-3 border-t border-rule pt-3">
            <div className="inline-flex border border-ink">
              <button
                type="button"
                aria-pressed={isAllCourses}
                onClick={() => setIsAllCourses(true)}
                className={`min-h-[38px] border-r border-ink px-3.5 text-sm font-semibold ${
                  isAllCourses ? 'bg-board text-paper' : 'bg-paper text-ink'
                }`}
              >
                All courses
              </button>
              <button
                type="button"
                aria-pressed={!isAllCourses}
                onClick={() => setIsAllCourses(false)}
                className={`min-h-[38px] px-3.5 text-sm font-semibold ${
                  !isAllCourses ? 'bg-board text-paper' : 'bg-paper text-ink'
                }`}
              >
                Selected courses
              </button>
            </div>

            {!isAllCourses && (
              <DepartmentStreamPicker
                heading="Assign to courses"
                departments={departments}
                selectedIds={selectedDeptIds}
                onChange={setSelectedDeptIds}
              />
            )}
          </div>

          <button
            type="submit"
            disabled={saving}
            className="min-h-[42px] rounded-[2px] bg-board px-4 py-2 text-sm font-semibold text-paper hover:bg-ink disabled:opacity-60"
          >
            Add material
          </button>
        </form>

        {loading && <LoadingBoard label="Loading preparation materials…" />}
        {!loading && items.length === 0 && (
          <EmptyState title="No resources yet" description="Add a preparation link above." />
        )}
        {!loading && items.length > 0 && (
          <ul className="divide-y divide-rule border border-ink bg-paper">
            {items.map((item) => (
              <li key={item.id} className="space-y-3 px-4 py-3.5">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h3 className="text-base font-bold text-ink">{item.title}</h3>
                    <p className="text-xs font-semibold text-slate-muted">
                      <span className="capitalize">{item.category}</span> ·{' '}
                      <span className="text-ink">{formatPrepCourses(item)}</span>
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => (editingId === item.id ? setEditingId(null) : startEdit(item))}
                      className="min-h-[38px] w-fit rounded-[2px] border border-ink bg-paper px-3 py-1 text-sm font-semibold text-ink"
                    >
                      {editingId === item.id ? 'Close' : 'Edit'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(null);
                        setConfirmDeleteId(item.id);
                      }}
                      className="min-h-[38px] w-fit rounded-[2px] border border-red bg-paper px-3 py-1 text-sm font-semibold text-red"
                    >
                      Delete
                    </button>
                  </div>
                </div>

                {editingId === item.id && (
                  <div className="space-y-3 border-t border-rule pt-3">
                    <div className="grid gap-3 sm:grid-cols-3">
                      <label className="block space-y-1">
                        <span className="text-xs font-semibold text-ink">Title</span>
                        <input
                          type="text"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          className="min-h-[38px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-semibold text-ink">Category</span>
                        <select
                          value={editCategory}
                          onChange={(e) =>
                            setEditCategory(
                              e.target.value as 'aptitude' | 'technical' | 'interview',
                            )
                          }
                          className="min-h-[38px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
                        >
                          <option value="aptitude">Aptitude</option>
                          <option value="technical">Technical</option>
                          <option value="interview">Interview</option>
                        </select>
                      </label>
                      {!editIsFile && (
                        <label className="block space-y-1">
                          <span className="text-xs font-semibold text-ink">Link (https://)</span>
                          <input
                            type="url"
                            value={editUrl}
                            onChange={(e) => setEditUrl(e.target.value)}
                            className="min-h-[38px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
                          />
                        </label>
                      )}
                    </div>

                    <div className="space-y-3">
                      <div className="inline-flex border border-ink">
                        <button
                          type="button"
                          aria-pressed={editAllCourses}
                          onClick={() => setEditAllCourses(true)}
                          className={`min-h-[34px] border-r border-ink px-3 text-xs font-semibold ${
                            editAllCourses ? 'bg-board text-paper' : 'bg-paper text-ink'
                          }`}
                        >
                          All courses
                        </button>
                        <button
                          type="button"
                          aria-pressed={!editAllCourses}
                          onClick={() => setEditAllCourses(false)}
                          className={`min-h-[34px] px-3 text-xs font-semibold ${
                            !editAllCourses ? 'bg-board text-paper' : 'bg-paper text-ink'
                          }`}
                        >
                          Selected courses
                        </button>
                      </div>

                      {!editAllCourses && (
                        <DepartmentStreamPicker
                          heading="Assign to courses"
                          departments={departments}
                          selectedIds={editDeptIds}
                          onChange={setEditDeptIds}
                        />
                      )}
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleSaveEdit(item.id)}
                        className="min-h-[38px] rounded-[2px] bg-board px-3.5 py-1 text-sm font-semibold text-paper disabled:opacity-60"
                      >
                        {saving ? 'Saving…' : 'Save changes'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3.5 py-1 text-sm font-semibold text-ink"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {confirmDeleteId === item.id && (
                  <div className="flex flex-col gap-3 border border-red/40 border-l-4 border-l-red bg-surface-alt px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-sm text-ink">
                      Delete preparation material <strong>{item.title}</strong>? It will be hidden
                      from student and officer Prep lists while history stays intact.
                    </p>
                    <div className="flex shrink-0 gap-2">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleDelete(item)}
                        className="min-h-[38px] rounded-[2px] bg-red px-3 py-1 text-sm font-semibold text-paper disabled:opacity-60"
                      >
                        Confirm delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3 py-1 text-sm font-semibold text-ink"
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
      </div>
    </AppShell>
  );
}
