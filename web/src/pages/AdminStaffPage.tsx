import { Plus } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useAuth } from '../auth/AuthContext';
import { AppShell } from '../components/AppShell';
import { DeletedAdminPanel } from '../components/DeletedAdminPanel';
import {
  EmptyState,
  ErrorBanner,
  LoadingBoard,
  SuccessBanner,
} from '../components/FeedbackStates';
import { ApiError, apiRequest } from '../lib/api';
import { formatCourseInGroup, formatCourseStandalone } from '../lib/courses';
import { formatDateTime } from '../lib/time';

type RoleFilter = 'all' | 'super_admin' | 'admin' | 'coordinator';

interface DepartmentOption {
  id: number;
  departmentName?: string;
  name: string;
  stream: 'aided' | 'unaided';
}

interface StaffRow {
  id: string;
  name: string;
  email: string;
  role: 'super_admin' | 'admin' | 'coordinator';
  departmentId: number | null;
  departmentName: string | null;
  departmentStream: 'aided' | 'unaided' | null;
  isActive: boolean;
  activatedAt: string | null;
  mfaEnabled?: boolean;
  createdAt: string;
}

interface Paginated<T> {
  items: T[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export function AdminStaffPage({ subNav }: { subNav?: ReactNode } = {}) {
  const { user: currentUser } = useAuth();
  const [departments, setDepartments] = useState<DepartmentOption[]>([]);
  const [staffData, setStaffData] = useState<Paginated<StaffRow> | null>(null);
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all');
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newRole, setNewRole] = useState<'admin' | 'coordinator'>('coordinator');
  const [newDeptId, setNewDeptId] = useState('');
  const [saving, setSaving] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editDeptId, setEditDeptId] = useState('');

  const [confirmDeactivateId, setConfirmDeactivateId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmResetMfaId, setConfirmResetMfaId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadDepartments = useCallback(async () => {
    try {
      const res = await apiRequest<Paginated<DepartmentOption>>(
        '/api/super-admin/departments?page=1&limit=100',
      );
      setDepartments(res.items);
    } catch {
      // Handled by main load banner if needed.
    }
  }, []);

  const loadStaff = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true);
    setError(null);
    const params = new URLSearchParams({ page: String(page), limit: '20' });
    if (roleFilter !== 'all') params.set('role', roleFilter);
    try {
      const res = await apiRequest<Paginated<StaffRow>>(
        `/api/super-admin/staff?${params.toString()}`,
      );
      setStaffData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load staff accounts.');
    } finally {
      setLoading(false);
    }
  }, [page, roleFilter]);

  useEffect(() => {
    void loadDepartments();
  }, [loadDepartments]);

  useEffect(() => {
    void loadStaff(true);
  }, [loadStaff]);

  const aidedDepts = departments.filter((d) => d.stream === 'aided');
  const unaidedDepts = departments.filter((d) => d.stream === 'unaided');

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        name: newName.trim(),
        email: newEmail.trim(),
        role: newRole,
      };
      if (newRole === 'coordinator') {
        payload.departmentId = Number(newDeptId);
      }
      await apiRequest('/api/super-admin/staff', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setNewName('');
      setNewEmail('');
      setNewDeptId('');
      await loadStaff(false);
      setSuccess('Staff account added and activation link queued.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add staff account.');
    } finally {
      setSaving(false);
    }
  };

  const handleUpdate = async (row: StaffRow) => {
    setError(null);
    setSuccess(null);
    setBusyId(row.id);
    try {
      const payload: Record<string, unknown> = { name: editName.trim() };
      if (editEmail.trim() && editEmail.trim().toLowerCase() !== row.email.toLowerCase()) {
        payload.email = editEmail.trim();
      }
      if (row.role === 'coordinator' && editDeptId) {
        payload.departmentId = Number(editDeptId);
      }
      await apiRequest(`/api/super-admin/staff/${row.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setEditingId(null);
      await loadStaff(false);
      setSuccess(
        payload.email
          ? 'Staff account updated. Old sessions cancelled and new activation link queued.'
          : 'Staff account updated.',
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update staff account.');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleActive = async (row: StaffRow, nextActive: boolean) => {
    setError(null);
    setSuccess(null);
    setBusyId(row.id);
    try {
      await apiRequest(`/api/super-admin/staff/${row.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: nextActive }),
      });
      setConfirmDeactivateId(null);
      setConfirmDeleteId(null);
      await loadStaff(false);
      setSuccess(nextActive ? 'Account reactivated.' : 'Account deactivated.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update account status.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (row: StaffRow) => {
    setError(null);
    setSuccess(null);
    setBusyId(row.id);
    try {
      await apiRequest(`/api/super-admin/staff/${row.id}`, {
        method: 'DELETE',
      });
      setConfirmDeleteId(null);
      await loadStaff(false);
      setSuccess('Staff account deleted. Their email is now free to reuse.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete staff account.');
    } finally {
      setBusyId(null);
    }
  };

  const handleResendActivation = async (row: StaffRow) => {
    setError(null);
    setSuccess(null);
    setBusyId(row.id);
    try {
      await apiRequest(`/api/super-admin/staff/${row.id}/resend-activation`, {
        method: 'POST',
      });
      setSuccess('Activation link queued.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send activation link.');
    } finally {
      setBusyId(null);
    }
  };

  const handleResetMfa = async (row: StaffRow) => {
    setError(null);
    setSuccess(null);
    setBusyId(row.id);
    try {
      await apiRequest(`/api/super-admin/staff/${row.id}/reset-mfa`, {
        method: 'POST',
      });
      setConfirmResetMfaId(null);
      await loadStaff(false);
      setSuccess(`Two-step login reset for ${row.name}. They must set up an authenticator app on next sign-in.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reset two-step login.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="border-b-2 border-ink pb-3">
          <h1 className="text-4xl font-extrabold leading-none text-ink sm:text-5xl">
            Staff accounts
          </h1>
          <p className="mt-1.5 text-sm text-slate-muted">
            Manage placement officers and course Staff Coordinators.
          </p>
        </div>

        {subNav}

        {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}
        {error && <ErrorBanner message={error} onRetry={() => void loadStaff(true)} />}

        <form
          onSubmit={(e) => void handleCreate(e)}
          className="space-y-4 border border-ink bg-paper p-4"
        >
          <h2 className="text-xl font-bold text-ink">Add staff account</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Full name</span>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Kavitha Menon"
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Email</span>
              <input
                type="email"
                required
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="staffcoord@campus-fake.edu"
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Role</span>
              <select
                value={newRole}
                onChange={(e) => {
                  const next = e.target.value as 'admin' | 'coordinator';
                  setNewRole(next);
                  if (next === 'admin') setNewDeptId('');
                }}
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
              >
                <option value="coordinator">Staff Coordinator</option>
                <option value="admin">Placement Officer</option>
              </select>
            </label>
            {newRole === 'coordinator' && (
              <label className="block space-y-1">
                <span className="text-sm font-semibold text-ink">Course</span>
                <select
                  required
                  value={newDeptId}
                  onChange={(e) => setNewDeptId(e.target.value)}
                  className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
                >
                  <option value="">Select course…</option>
                  {aidedDepts.length > 0 && (
                    <optgroup label="Aided">
                      {aidedDepts.map((d) => (
                        <option key={d.id} value={d.id}>
                          {formatCourseInGroup(d.name)}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {unaidedDepts.length > 0 && (
                    <optgroup label="Unaided">
                      {unaidedDepts.map((d) => (
                        <option key={d.id} value={d.id}>
                          {formatCourseInGroup(d.name)}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </label>
            )}
          </div>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-[2px] bg-board px-4 py-2 text-sm font-semibold text-paper hover:bg-ink disabled:opacity-60"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add staff account
          </button>
        </form>

        <div
          role="group"
          aria-label="Filter staff by role"
          className="inline-flex border border-ink bg-paper"
        >
          {(
            currentUser?.role === 'admin'
              ? ([
                  { id: 'all', label: 'All' },
                  { id: 'admin', label: 'Officers' },
                  { id: 'coordinator', label: 'Staff Coordinators' },
                ] as const)
              : ([
                  { id: 'all', label: 'All' },
                  { id: 'super_admin', label: 'Super Admins' },
                  { id: 'admin', label: 'Officers' },
                  { id: 'coordinator', label: 'Staff Coordinators' },
                ] as const)
          ).map((option, idx, arr) => (
            <button
              key={option.id}
              type="button"
              aria-pressed={roleFilter === option.id}
              onClick={() => {
                setRoleFilter(option.id);
                setPage(1);
              }}
              className={`min-h-[40px] px-3.5 py-1.5 text-sm font-semibold ${
                idx < arr.length - 1 ? 'border-r border-ink' : ''
              } ${
                roleFilter === option.id
                  ? 'bg-board text-paper'
                  : 'bg-paper text-ink hover:bg-surface-alt'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>

        {loading && <LoadingBoard label="Loading staff accounts…" />}

        {!loading && staffData && (
          <>
            {staffData.items.length === 0 ? (
              <EmptyState
                title="No staff accounts found"
                description="Add a placement officer or Staff Coordinator above."
              />
            ) : (
              <ul className="divide-y divide-rule border border-ink bg-paper">
                {staffData.items.map((row) => {
                  const isEditing = editingId === row.id;
                  const confirmingDeactivate = confirmDeactivateId === row.id;
                  const confirmingDelete = confirmDeleteId === row.id;
                  const confirmingResetMfa = confirmResetMfaId === row.id;
                  const deptLabel =
                    row.role === 'coordinator' && row.departmentName
                      ? formatCourseStandalone({
                          name: row.departmentName,
                          stream: row.departmentStream ?? undefined,
                        })
                      : 'All courses';

                  return (
                    <li key={row.id} className="space-y-3 px-4 py-4">
                      {isEditing ? (
                        <div className="space-y-3">
                          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                            <label className="block space-y-1">
                              <span className="text-xs font-semibold text-ink">Full name</span>
                              <input
                                type="text"
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                className="min-h-[40px] w-full rounded-[2px] border border-ink bg-paper px-2.5 text-sm text-ink"
                              />
                            </label>
                            <label className="block space-y-1">
                              <span className="text-xs font-semibold text-ink">Email</span>
                              <input
                                type="email"
                                value={editEmail}
                                onChange={(e) => setEditEmail(e.target.value)}
                                className="min-h-[40px] w-full rounded-[2px] border border-ink bg-paper px-2.5 text-sm text-ink"
                              />
                            </label>
                            {row.role === 'coordinator' && (
                              <label className="block space-y-1">
                                <span className="text-xs font-semibold text-ink">Course</span>
                                <select
                                  value={editDeptId}
                                  onChange={(e) => setEditDeptId(e.target.value)}
                                  className="min-h-[40px] w-full rounded-[2px] border border-ink bg-paper px-2.5 text-sm text-ink"
                                >
                                  {aidedDepts.length > 0 && (
                                    <optgroup label="Aided">
                                      {aidedDepts.map((d) => (
                                        <option key={d.id} value={d.id}>
                                          {formatCourseInGroup(d.name)}
                                        </option>
                                      ))}
                                    </optgroup>
                                  )}
                                  {unaidedDepts.length > 0 && (
                                    <optgroup label="Unaided">
                                      {unaidedDepts.map((d) => (
                                        <option key={d.id} value={d.id}>
                                          {formatCourseInGroup(d.name)}
                                        </option>
                                      ))}
                                    </optgroup>
                                  )}
                                </select>
                              </label>
                            )}
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              disabled={busyId === row.id}
                              onClick={() => void handleUpdate(row)}
                              className="min-h-[38px] rounded-[2px] bg-board px-3.5 py-1.5 text-sm font-semibold text-paper hover:bg-ink disabled:opacity-60"
                            >
                              Save changes
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3.5 py-1.5 text-sm font-semibold text-ink hover:bg-surface-alt"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-base font-bold text-ink">{row.name}</h3>
                              <span
                                className={`rounded-[2px] px-2 py-0.5 text-xs font-semibold ${
                                  row.isActive ? 'bg-green text-paper' : 'bg-rule text-ink'
                                }`}
                              >
                                {row.isActive ? 'Active' : 'Inactive'}
                              </span>
                              {row.isActive && !row.activatedAt && (
                                <span className="rounded-[2px] bg-amber px-2 py-0.5 text-xs font-bold text-ink">
                                  Pending activation
                                </span>
                              )}
                              {(row.role === 'admin' || row.role === 'super_admin') &&
                                (row.mfaEnabled ? (
                                  <span className="rounded-[2px] border border-green/40 bg-surface-alt px-2 py-0.5 text-xs font-semibold text-green">
                                    2-step active
                                  </span>
                                ) : (
                                  <span className="rounded-[2px] border border-rule bg-surface-alt px-2 py-0.5 text-xs font-semibold text-slate-muted">
                                    2-step pending
                                  </span>
                                ))}
                            </div>
                            <p className="text-sm text-slate-muted">{row.email}</p>
                            <p className="text-sm text-ink">
                              {row.role === 'super_admin'
                                ? 'Super Admin'
                                : row.role === 'admin'
                                  ? 'Placement Officer'
                                  : 'Staff Coordinator'}{' '}
                              · {row.role === 'coordinator' ? deptLabel : 'All courses'}
                              {currentUser?.id === row.id ? ' (You)' : ''}
                            </p>
                            <p className="text-xs text-slate-muted">
                              Added {formatDateTime(row.createdAt)}
                            </p>
                          </div>

                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(row.id);
                                setEditName(row.name);
                                setEditEmail(row.email);
                                setEditDeptId(row.departmentId ? String(row.departmentId) : '');
                              }}
                              className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3 py-1 text-sm font-semibold text-ink hover:bg-surface-alt"
                            >
                              Edit
                            </button>
                            {row.isActive && !row.activatedAt && (
                              <button
                                type="button"
                                disabled={busyId === row.id}
                                onClick={() => void handleResendActivation(row)}
                                className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3 py-1 text-sm font-semibold text-ink hover:bg-surface-alt disabled:opacity-60"
                              >
                                Resend link
                              </button>
                            )}
                            {currentUser?.id !== row.id &&
                              (row.role === 'admin' ||
                                row.role === 'coordinator' ||
                                row.role === 'super_admin') &&
                              row.mfaEnabled && (
                                <button
                                  type="button"
                                  disabled={busyId === row.id}
                                  onClick={() => {
                                    setConfirmDeactivateId(null);
                                    setConfirmDeleteId(null);
                                    setConfirmResetMfaId(row.id);
                                  }}
                                  className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3 py-1 text-sm font-semibold text-ink hover:bg-surface-alt disabled:opacity-60"
                                >
                                  Reset 2-step login
                                </button>
                              )}
                            {currentUser?.id !== row.id &&
                              (row.isActive ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmDeleteId(null);
                                    setConfirmDeactivateId(row.id);
                                  }}
                                  className="min-h-[38px] rounded-[2px] border border-red bg-paper px-3 py-1 text-sm font-semibold text-red hover:bg-surface-alt"
                                >
                                  Deactivate
                                </button>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    disabled={busyId === row.id}
                                    onClick={() => void handleToggleActive(row, true)}
                                    className="min-h-[38px] rounded-[2px] border border-green bg-paper px-3 py-1 text-sm font-semibold text-green hover:bg-surface-alt disabled:opacity-60"
                                  >
                                    Activate
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmDeactivateId(null);
                                      setConfirmDeleteId(row.id);
                                    }}
                                    className="min-h-[38px] rounded-[2px] border border-red bg-paper px-3 py-1 text-sm font-semibold text-red hover:bg-surface-alt"
                                  >
                                    Delete
                                  </button>
                                </>
                              ))}
                          </div>
                        </div>
                      )}

                      {confirmingDeactivate && (
                        <div className="flex flex-col gap-3 border border-red/40 border-l-4 border-l-red bg-surface-alt px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
                          <p className="text-sm text-ink">
                            Deactivating <strong>{row.name}</strong> will sign them out and block
                            future sign-ins.
                          </p>
                          <div className="flex shrink-0 gap-2">
                            <button
                              type="button"
                              disabled={busyId === row.id}
                              onClick={() => void handleToggleActive(row, false)}
                              className="min-h-[38px] rounded-[2px] bg-red px-3 py-1 text-sm font-semibold text-paper hover:opacity-90 disabled:opacity-60"
                            >
                              Confirm deactivate
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeactivateId(null)}
                              className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3 py-1 text-sm font-semibold text-ink"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}

                      {confirmingResetMfa && (
                        <div className="flex flex-col gap-3 border border-amber border-l-4 border-l-amber bg-surface-alt px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
                          <p className="text-sm text-ink">
                            Reset two-step login for <strong>{row.name}</strong>? Their active
                            sessions will end, old recovery codes will stop working, and they must
                            set up a new authenticator app next time they sign in.
                          </p>
                          <div className="flex shrink-0 gap-2">
                            <button
                              type="button"
                              disabled={busyId === row.id}
                              onClick={() => void handleResetMfa(row)}
                              className="min-h-[38px] rounded-[2px] bg-board px-3 py-1 text-sm font-semibold text-paper hover:bg-ink disabled:opacity-60"
                            >
                              Confirm reset
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmResetMfaId(null)}
                              className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3 py-1 text-sm font-semibold text-ink"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}

                      {confirmingDelete && (
                        <div className="flex flex-col gap-3 border border-red/40 border-l-4 border-l-red bg-surface-alt px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
                          <p className="text-sm text-ink">
                            Delete <strong>{row.name}</strong> from the staff list and free{' '}
                            <strong>{row.email}</strong> for reuse? Past records and activity logs
                            stay intact.
                          </p>
                          <div className="flex shrink-0 gap-2">
                            <button
                              type="button"
                              disabled={busyId === row.id}
                              onClick={() => void handleDelete(row)}
                              className="min-h-[38px] rounded-[2px] bg-red px-3 py-1 text-sm font-semibold text-paper hover:opacity-90 disabled:opacity-60"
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
                  );
                })}
              </ul>
            )}

            {staffData.pagination.totalPages > 1 && (
              <div className="flex items-center justify-between gap-3 pt-1">
                <p className="text-sm text-slate-muted">
                  Page {staffData.pagination.page} of {staffData.pagination.totalPages}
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
                    disabled={page >= staffData.pagination.totalPages}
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

        <DeletedAdminPanel kind="staff" onRestored={() => void loadStaff(false)} />
      </div>
    </AppShell>
  );
}
