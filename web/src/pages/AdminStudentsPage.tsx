import { ExternalLink, Plus, Search } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { AppShell } from '../components/AppShell';
import { DeletedAdminPanel } from '../components/DeletedAdminPanel';
import {
  EmptyState,
  ErrorBanner,
  LoadingBoard,
  SuccessBanner,
} from '../components/FeedbackStates';
import { StudentCsvImportPanel } from '../components/StudentCsvImportPanel';
import { ApiError, apiRequest } from '../lib/api';
import { formatCourseInGroup, formatCourseStandalone } from '../lib/courses';
import { formatCgpa } from '../lib/format';
import { formatDateTime } from '../lib/time';

interface DepartmentOption {
  id: number;
  name: string;
  stream: 'aided' | 'unaided';
}

interface AdminStudentRow {
  id: string;
  name: string;
  email: string;
  registerNo: string;
  departmentId: number;
  departmentName: string;
  departmentStream: 'aided' | 'unaided';
  batchYear: number;
  cgpa: number | null;
  arrears: number;
  isActive: boolean;
  activatedAt: string | null;
  lastLoginAt: string | null;
  resumeFileId: string | null;
}

interface Paginated<T> {
  items: T[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export function AdminStudentsPage() {
  const [departments, setDepartments] = useState<DepartmentOption[]>([]);
  const [data, setData] = useState<Paginated<AdminStudentRow> | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Create form
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newRegNo, setNewRegNo] = useState('');
  const [newDeptId, setNewDeptId] = useState('');
  const [newBatch, setNewBatch] = useState('2026');
  const [newCgpa, setNewCgpa] = useState('');
  const [newArrears, setNewArrears] = useState('0');

  // Edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editRegNo, setEditRegNo] = useState('');
  const [editDeptId, setEditDeptId] = useState('');
  const [editBatch, setEditBatch] = useState('');
  const [editCgpa, setEditCgpa] = useState('');
  const [editArrears, setEditArrears] = useState('');
  const [editActive, setEditActive] = useState(true);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const loadDepartments = useCallback(async () => {
    try {
      const res = await apiRequest<Paginated<DepartmentOption>>(
        '/api/super-admin/departments?page=1&limit=100',
      );
      setDepartments(res.items);
    } catch {
      // Main list error banner handles connectivity errors.
    }
  }, []);

  const loadStudents = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true);
    setError(null);
    const params = new URLSearchParams({ page: String(page), limit: '25' });
    if (activeQuery) params.set('q', activeQuery);
    try {
      const res = await apiRequest<Paginated<AdminStudentRow>>(
        `/api/super-admin/students?${params.toString()}`,
      );
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load students.');
    } finally {
      setLoading(false);
    }
  }, [page, activeQuery]);

  useEffect(() => {
    void loadDepartments();
  }, [loadDepartments]);

  useEffect(() => {
    void loadStudents(true);
  }, [loadStudents]);

  const aidedDepts = departments.filter((d) => d.stream === 'aided');
  const unaidedDepts = departments.filter((d) => d.stream === 'unaided');

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      await apiRequest('/api/super-admin/students', {
        method: 'POST',
        body: JSON.stringify({
          name: newName.trim(),
          email: newEmail.trim(),
          registerNo: newRegNo.trim().toUpperCase(),
          departmentId: Number(newDeptId),
          batchYear: Number(newBatch),
          cgpa: newCgpa.trim() === '' ? null : Number(newCgpa),
          arrears: Number(newArrears),
        }),
      });
      setNewName('');
      setNewEmail('');
      setNewRegNo('');
      setNewDeptId('');
      setNewCgpa('');
      setNewArrears('0');
      await loadStudents(false);
      setSuccess('Student added and activation link queued.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add student.');
    } finally {
      setSaving(false);
    }
  };

  const handleUpdate = async (row: AdminStudentRow) => {
    setError(null);
    setSuccess(null);
    setSaving(true);
    const emailChanged = editEmail.trim().toLowerCase() !== row.email.toLowerCase();
    try {
      await apiRequest(`/api/super-admin/students/${row.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editName.trim(),
          email: editEmail.trim(),
          registerNo: editRegNo.trim().toUpperCase(),
          departmentId: Number(editDeptId),
          batchYear: Number(editBatch),
          cgpa: editCgpa.trim() === '' ? null : Number(editCgpa),
          arrears: Number(editArrears),
          isActive: editActive,
        }),
      });
      setEditingId(null);
      await loadStudents(false);
      setSuccess(
        emailChanged
          ? 'Student updated. Old sessions cancelled and new activation link queued.'
          : 'Student updated.',
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update student.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (row: AdminStudentRow) => {
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      const res = await apiRequest<{ message: string }>(`/api/super-admin/students/${row.id}`, {
        method: 'DELETE',
      });
      setConfirmDeleteId(null);
      await loadStudents(false);
      setSuccess(res.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete student.');
    } finally {
      setSaving(false);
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
          <p className="mt-1.5 text-sm text-slate-muted">
            Create, edit directly, and remove student records. All changes are recorded in the
            activity log.
          </p>
        </div>

        {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}
        {error && <ErrorBanner message={error} onRetry={() => void loadStudents(true)} />}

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

        <form
          onSubmit={(e) => void handleCreate(e)}
          className="space-y-4 border border-ink bg-paper p-4"
        >
          <h2 className="text-xl font-bold text-ink">Add student</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Full name</span>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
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
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Register number</span>
              <input
                type="text"
                required
                value={newRegNo}
                onChange={(e) => setNewRegNo(e.target.value)}
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink uppercase"
              />
            </label>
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
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Batch year</span>
              <input
                type="number"
                required
                min={2000}
                max={2100}
                value={newBatch}
                onChange={(e) => setNewBatch(e.target.value)}
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">CGPA (optional)</span>
              <input
                type="number"
                min={0}
                max={10}
                step="0.01"
                placeholder="Not provided"
                value={newCgpa}
                onChange={(e) => setNewCgpa(e.target.value)}
                className="min-h-[42px] w-full rounded-[2px] border border-ink bg-paper px-3 text-sm text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-sm font-semibold text-ink">Arrears</span>
              <input
                type="number"
                required
                min={0}
                max={100}
                value={newArrears}
                onChange={(e) => setNewArrears(e.target.value)}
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
            Add student
          </button>
        </form>

        <form onSubmit={handleSearch} className="flex flex-col gap-2 sm:flex-row sm:items-center">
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
              placeholder="Search by name, email, or register number"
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

        {loading && <LoadingBoard label="Loading students…" />}

        {!loading && data && (
          <>
            {data.items.length === 0 ? (
              <EmptyState
                title="No students found"
                description="Add a student above or try another search."
              />
            ) : (
              <ul className="divide-y divide-rule border border-ink bg-paper">
                {data.items.map((row) => {
                  const isEditing = editingId === row.id;
                  const confirmingDelete = confirmDeleteId === row.id;
                  return (
                    <li key={row.id} className="space-y-3 px-4 py-4">
                      {isEditing ? (
                        <div className="space-y-3">
                          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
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
                            <label className="block space-y-1">
                              <span className="text-xs font-semibold text-ink">
                                Register number
                              </span>
                              <input
                                type="text"
                                value={editRegNo}
                                onChange={(e) => setEditRegNo(e.target.value)}
                                className="min-h-[40px] w-full rounded-[2px] border border-ink bg-paper px-2.5 text-sm text-ink uppercase"
                              />
                            </label>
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
                            <label className="block space-y-1">
                              <span className="text-xs font-semibold text-ink">Batch year</span>
                              <input
                                type="number"
                                value={editBatch}
                                onChange={(e) => setEditBatch(e.target.value)}
                                className="min-h-[40px] w-full rounded-[2px] border border-ink bg-paper px-2.5 text-sm text-ink"
                              />
                            </label>
                            <label className="block space-y-1">
                              <span className="text-xs font-semibold text-ink">CGPA (optional)</span>
                              <input
                                type="number"
                                step="0.01"
                                min={0}
                                max={10}
                                placeholder="Not provided"
                                value={editCgpa}
                                onChange={(e) => setEditCgpa(e.target.value)}
                                className="min-h-[40px] w-full rounded-[2px] border border-ink bg-paper px-2.5 text-sm text-ink"
                              />
                            </label>
                            <label className="block space-y-1">
                              <span className="text-xs font-semibold text-ink">Arrears</span>
                              <input
                                type="number"
                                min={0}
                                max={100}
                                value={editArrears}
                                onChange={(e) => setEditArrears(e.target.value)}
                                className="min-h-[40px] w-full rounded-[2px] border border-ink bg-paper px-2.5 text-sm text-ink"
                              />
                            </label>
                            <label className="flex items-center gap-2 pt-5 text-sm font-semibold text-ink">
                              <input
                                type="checkbox"
                                checked={editActive}
                                onChange={(e) => setEditActive(e.target.checked)}
                              />
                              Active account
                            </label>
                          </div>
                          <p className="text-xs text-slate-muted">
                            Changing the email ends the student&apos;s sessions, cancels old links,
                            and sends a new activation link to the new address.
                          </p>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              disabled={saving}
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
                              <span className="text-sm font-semibold text-slate-muted">
                                {row.registerNo}
                              </span>
                              {!row.isActive && (
                                <span className="rounded-[2px] bg-rule px-2 py-0.5 text-xs font-semibold text-ink">
                                  Inactive
                                </span>
                              )}
                              {row.isActive && !row.activatedAt && (
                                <span className="rounded-[2px] bg-amber px-2 py-0.5 text-xs font-bold text-ink">
                                  Not activated
                                </span>
                              )}
                            </div>
                            <p className="break-all text-sm text-slate-muted">{row.email}</p>
                            <p className="text-sm text-ink">
                              {formatCourseStandalone({
                                name: row.departmentName,
                                stream: row.departmentStream,
                              })}{' '}
                              · Batch {row.batchYear} · CGPA {formatCgpa(row.cgpa)} · {row.arrears}{' '}
                              {row.arrears === 1 ? 'arrear' : 'arrears'}
                            </p>
                            {row.lastLoginAt && (
                              <p className="text-xs text-slate-muted">
                                Last signed in: {formatDateTime(row.lastLoginAt)}
                              </p>
                            )}
                          </div>

                          <div className="flex flex-wrap gap-2">
                            {row.resumeFileId && (
                              <a
                                href={`/api/files/${row.resumeFileId}?inline=1`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex min-h-[38px] items-center gap-1 rounded-[2px] border border-ink bg-paper px-3 py-1 text-sm font-semibold text-ink hover:bg-surface-alt"
                              >
                                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                                Resume
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmDeleteId(null);
                                setEditingId(row.id);
                                setEditName(row.name);
                                setEditEmail(row.email);
                                setEditRegNo(row.registerNo);
                                setEditDeptId(String(row.departmentId));
                                setEditBatch(String(row.batchYear));
                                setEditCgpa(row.cgpa !== null ? row.cgpa.toFixed(2) : '');
                                setEditArrears(String(row.arrears));
                                setEditActive(row.isActive);
                              }}
                              className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3 py-1 text-sm font-semibold text-ink hover:bg-surface-alt"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(null);
                                setConfirmDeleteId(row.id);
                              }}
                              className="min-h-[38px] rounded-[2px] border border-red bg-paper px-3 py-1 text-sm font-semibold text-red hover:bg-surface-alt"
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                      )}

                      {confirmingDelete && (
                        <div className="flex flex-col gap-3 border border-red/40 border-l-4 border-l-red bg-surface-alt px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
                          <p className="text-sm text-ink">
                            Delete student <strong>{row.name}</strong> ({row.registerNo})? They will
                            be signed out and unable to sign in, their email{' '}
                            <strong>{row.email}</strong> and register number will be free to reuse,
                            and past applications and results will stay intact.
                          </p>
                          <div className="flex shrink-0 gap-2">
                            <button
                              type="button"
                              disabled={saving}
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

        <DeletedAdminPanel kind="students" onRestored={() => void loadStudents(false)} />
      </div>
    </AppShell>
  );
}
