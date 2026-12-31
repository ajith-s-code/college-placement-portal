import { Plus } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { AppShell } from '../components/AppShell';
import { DeletedAdminPanel } from '../components/DeletedAdminPanel';
import {
  EmptyState,
  ErrorBanner,
  LoadingBoard,
  SuccessBanner,
} from '../components/FeedbackStates';
import { ApiError, apiRequest } from '../lib/api';
import { formatCourseInGroup } from '../lib/courses';

type StreamFilter = 'all' | 'aided' | 'unaided';

interface DepartmentRow {
  id: number;
  departmentName: string;
  name: string;
  stream: 'aided' | 'unaided';
  studentCount: number;
  hasActiveCoordinator: boolean;
}

interface PaginatedDepartments {
  items: DepartmentRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export function AdminDepartmentsPage({ subNav }: { subNav?: ReactNode } = {}) {
  const [data, setData] = useState<PaginatedDepartments | null>(null);
  const [streamFilter, setStreamFilter] = useState<StreamFilter>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [newDepartmentName, setNewDepartmentName] = useState('');
  const [newName, setNewName] = useState('');
  const [newStream, setNewStream] = useState<'aided' | 'unaided'>('unaided');
  const [saving, setSaving] = useState(false);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDepartmentName, setEditDepartmentName] = useState('');
  const [editName, setEditName] = useState('');
  const [editStream, setEditStream] = useState<'aided' | 'unaided'>('unaided');
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const loadDepartments = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<PaginatedDepartments>(
        '/api/super-admin/departments?page=1&limit=100',
      );
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load departments.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDepartments(true);
  }, [loadDepartments]);

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      await apiRequest('/api/super-admin/departments', {
        method: 'POST',
        body: JSON.stringify({
          departmentName: newDepartmentName.trim(),
          name: newName.trim(),
          stream: newStream,
        }),
      });
      setNewDepartmentName('');
      setNewName('');
      setNewStream('unaided');
      await loadDepartments(false);
      setSuccess('Department added.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add department.');
    } finally {
      setSaving(false);
    }
  };

  const handleUpdate = async (id: number) => {
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      await apiRequest(`/api/super-admin/departments/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          departmentName: editDepartmentName.trim(),
          name: editName.trim(),
          stream: editStream,
        }),
      });
      setEditingId(null);
      await loadDepartments(false);
      setSuccess('Department updated.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update department.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: number) => {
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      await apiRequest(`/api/super-admin/departments/${id}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      await loadDepartments(false);
      setSuccess('Department deleted.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete department.');
    } finally {
      setSaving(false);
    }
  };

  const allItems = data?.items ?? [];
  const aidedItems = allItems.filter((d) => d.stream === 'aided');
  const unaidedItems = allItems.filter((d) => d.stream === 'unaided');

  const visibleGroups: Array<{ label: string; items: DepartmentRow[] }> =
    streamFilter === 'aided'
      ? [{ label: 'Aided', items: aidedItems }]
      : streamFilter === 'unaided'
        ? [{ label: 'Unaided', items: unaidedItems }]
        : [
            { label: 'Aided', items: aidedItems },
            { label: 'Unaided', items: unaidedItems },
          ];

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="border-b-2 border-ink pb-3">
          <h1 className="text-4xl font-extrabold leading-none text-ink sm:text-5xl">
            Departments
          </h1>
          <p className="mt-1.5 text-sm text-slate-muted">
            Manage aided and unaided courses across the campus.
          </p>
        </div>

        {subNav}

        {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}
        {error && <ErrorBanner message={error} onRetry={() => void loadDepartments(true)} />}

        <form
          onSubmit={(e) => void handleCreate(e)}
          className="space-y-4 border border-ink bg-paper p-4"
        >
          <h2 className="text-xl font-bold text-ink">Add department</h2>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Department name</span>
              <input
                type="text"
                required
                value={newDepartmentName}
                onChange={(e) => setNewDepartmentName(e.target.value)}
                placeholder="Computer Science"
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Course</span>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="B.Sc. Data Science"
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Stream</span>
              <select
                value={newStream}
                onChange={(e) => setNewStream(e.target.value as 'aided' | 'unaided')}
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
              >
                <option value="aided">Aided</option>
                <option value="unaided">Unaided</option>
              </select>
            </label>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-[2px] bg-board px-4 py-2 text-sm font-semibold text-paper hover:bg-ink disabled:opacity-60"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add department
          </button>
        </form>

        <div
          role="group"
          aria-label="Filter departments by stream"
          className="inline-flex border border-ink bg-paper"
        >
          {(
            [
              { id: 'all', label: `All (${allItems.length})` },
              { id: 'aided', label: `Aided (${aidedItems.length})` },
              { id: 'unaided', label: `Unaided (${unaidedItems.length})` },
            ] as const
          ).map((option, idx) => (
            <button
              key={option.id}
              type="button"
              aria-pressed={streamFilter === option.id}
              onClick={() => setStreamFilter(option.id)}
              className={`min-h-[40px] px-4 py-1.5 text-sm font-semibold ${
                idx < 2 ? 'border-r border-ink' : ''
              } ${
                streamFilter === option.id
                  ? 'bg-board text-paper'
                  : 'bg-paper text-ink hover:bg-surface-alt'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>

        {loading && <LoadingBoard label="Loading departments…" />}

        {!loading && data && allItems.length === 0 && (
          <EmptyState
            title="No departments yet"
            description="Add your first aided or unaided course above."
          />
        )}

        {!loading && data && allItems.length > 0 && (
          <div className="space-y-6">
            {visibleGroups.map((group) => (
              <section key={group.label} className="space-y-2">
                <h2 className="text-2xl font-bold text-ink">
                  {group.label} ({group.items.length})
                </h2>

                {group.items.length === 0 ? (
                  <p className="border border-rule bg-paper px-4 py-4 text-sm text-slate-muted">
                    No {group.label.toLowerCase()} courses added yet.
                  </p>
                ) : (
                  <ul className="divide-y divide-rule border border-ink bg-paper">
                    {group.items.map((dept) => {
                      const isEditing = editingId === dept.id;
                      const cleanCourse = formatCourseInGroup(dept.name);
                      return (
                        <li key={dept.id} className="px-4 py-3.5">
                          {isEditing ? (
                            <div className="space-y-3">
                              <div className="grid gap-3 sm:grid-cols-3">
                                <label className="block space-y-1">
                                  <span className="text-xs font-semibold text-ink">
                                    Department name
                                  </span>
                                  <input
                                    type="text"
                                    value={editDepartmentName}
                                    onChange={(e) => setEditDepartmentName(e.target.value)}
                                    className="min-h-[40px] w-full rounded-[2px] border border-ink bg-paper px-2.5 text-sm text-ink"
                                  />
                                </label>
                                <label className="block space-y-1">
                                  <span className="text-xs font-semibold text-ink">Course</span>
                                  <input
                                    type="text"
                                    value={editName}
                                    onChange={(e) => setEditName(e.target.value)}
                                    className="min-h-[40px] w-full rounded-[2px] border border-ink bg-paper px-2.5 text-sm text-ink"
                                  />
                                </label>
                                <label className="block space-y-1">
                                  <span className="text-xs font-semibold text-ink">Stream</span>
                                  <select
                                    value={editStream}
                                    onChange={(e) =>
                                      setEditStream(e.target.value as 'aided' | 'unaided')
                                    }
                                    className="min-h-[40px] w-full rounded-[2px] border border-ink bg-paper px-2.5 text-sm text-ink"
                                  >
                                    <option value="aided">Aided</option>
                                    <option value="unaided">Unaided</option>
                                  </select>
                                </label>
                              </div>
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  disabled={saving}
                                  onClick={() => void handleUpdate(dept.id)}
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
                            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                              <div className="min-w-0">
                                <h3 className="text-base font-bold text-ink">{cleanCourse}</h3>
                                {dept.departmentName &&
                                  dept.departmentName.toLowerCase() !== cleanCourse.toLowerCase() && (
                                    <p className="text-xs font-semibold text-slate-muted">
                                      Department: {dept.departmentName}
                                    </p>
                                  )}
                                <p className="mt-0.5 text-sm text-slate-muted">
                                  {dept.studentCount}{' '}
                                  {dept.studentCount === 1 ? 'student' : 'students'} ·{' '}
                                  <span
                                    className={
                                      dept.hasActiveCoordinator
                                        ? 'font-semibold text-green'
                                        : 'text-slate-muted'
                                    }
                                  >
                                    {dept.hasActiveCoordinator
                                      ? 'Staff Coordinator assigned'
                                      : 'No active Staff Coordinator'}
                                  </span>
                                </p>
                              </div>
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmDeleteId(null);
                                    setEditingId(dept.id);
                                    setEditDepartmentName(dept.departmentName);
                                    setEditName(dept.name);
                                    setEditStream(dept.stream);
                                  }}
                                  className="min-h-[38px] w-fit shrink-0 rounded-[2px] border border-ink bg-paper px-3 py-1 text-sm font-semibold text-ink hover:bg-surface-alt"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingId(null);
                                    setConfirmDeleteId(dept.id);
                                  }}
                                  className="min-h-[38px] w-fit shrink-0 rounded-[2px] border border-red bg-paper px-3 py-1 text-sm font-semibold text-red hover:bg-surface-alt"
                                >
                                  Delete
                                </button>
                              </div>
                            </div>
                          )}

                          {confirmDeleteId === dept.id && (
                            <div className="mt-3 flex flex-col gap-3 border border-red/40 border-l-4 border-l-red bg-surface-alt px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
                              <p className="text-sm text-ink">
                                Delete <strong>{cleanCourse}</strong> ({group.label})? It will be
                                hidden from course lists while past records remain intact. Deletion
                                is blocked if active students or Staff Coordinators are still
                                assigned.
                              </p>
                              <div className="flex shrink-0 gap-2">
                                <button
                                  type="button"
                                  disabled={saving}
                                  onClick={() => void handleDelete(dept.id)}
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
              </section>
            ))}
          </div>
        )}

        <DeletedAdminPanel kind="departments" onRestored={() => void loadDepartments(false)} />
      </div>
    </AppShell>
  );
}
