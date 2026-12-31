import { RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ErrorBanner, LoadingBoard, SuccessBanner } from './FeedbackStates';
import { ApiError, apiRequest } from '../lib/api';
import { formatCourseStandalone } from '../lib/courses';
import { formatDateTime } from '../lib/time';

type Kind = 'departments' | 'staff' | 'students';

interface DeletedDepartment {
  id: number;
  departmentName: string | null;
  name: string;
  stream: 'aided' | 'unaided';
  deletedAt: string;
}

interface DeletedStaff {
  id: string;
  name: string;
  email: string;
  role: string;
  departmentName: string | null;
  departmentStream: 'aided' | 'unaided' | null;
  deletedAt: string;
}

interface DeletedStudent {
  id: string;
  name: string;
  email: string;
  registerNo: string;
  departmentName: string | null;
  departmentStream: 'aided' | 'unaided' | null;
  batchYear: number;
  deletedAt: string;
}

export function DeletedAdminPanel({
  kind,
  onRestored,
}: {
  kind: Kind;
  onRestored: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmKey, setConfirmKey] = useState<string | null>(null);

  const [departments, setDepartments] = useState<DeletedDepartment[]>([]);
  const [staff, setStaff] = useState<DeletedStaff[]>([]);
  const [students, setStudents] = useState<DeletedStudent[]>([]);

  const loadDeleted = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{
        departments: DeletedDepartment[];
        staff: DeletedStaff[];
        students: DeletedStudent[];
      }>('/api/super-admin/deleted');
      setDepartments(res.departments);
      setStaff(res.staff);
      setStudents(res.students);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load deleted records.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      void loadDeleted();
    }
  }, [open, loadDeleted]);

  const handleRestore = async (path: string, key: string, fallbackMsg: string) => {
    setError(null);
    setSuccess(null);
    setBusyKey(key);
    try {
      const res = await apiRequest<{ message?: string }>(path, { method: 'POST' });
      setConfirmKey(null);
      setSuccess(res.message ?? fallbackMsg);
      await loadDeleted();
      onRestored();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not restore record.');
    } finally {
      setBusyKey(null);
    }
  };

  const count =
    kind === 'departments'
      ? departments.length
      : kind === 'staff'
        ? staff.length
        : students.length;

  const heading =
    kind === 'departments'
      ? 'Deleted courses'
      : kind === 'staff'
        ? 'Deleted staff accounts'
        : 'Deleted student accounts';

  return (
    <section className="space-y-3 border-t border-rule pt-4">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[2px] border border-ink bg-paper px-3.5 py-1.5 text-sm font-semibold text-ink hover:bg-surface-alt"
      >
        <RotateCcw className="h-4 w-4" aria-hidden="true" />
        {open ? `Hide ${heading.toLowerCase()}` : `Restore ${heading.toLowerCase()}`}
      </button>

      {open && (
        <div className="space-y-3 border border-ink bg-paper p-4">
          <h2 className="text-lg font-bold text-ink">{heading}</h2>
          {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}
          {error && <ErrorBanner message={error} onRetry={() => void loadDeleted()} />}
          {loading && <LoadingBoard label="Loading deleted items…" />}

          {!loading && count === 0 && (
            <p className="text-sm text-slate-muted">No deleted items to restore.</p>
          )}

          {!loading && kind === 'departments' && departments.length > 0 && (
            <ul className="divide-y divide-rule border border-rule">
              {departments.map((d) => {
                const key = `dept-${d.id}`;
                return (
                  <li key={key} className="space-y-2 px-3 py-3">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <p className="text-sm font-bold text-ink">
                          {formatCourseStandalone({ name: d.name, stream: d.stream })}
                        </p>
                        <p className="text-xs text-slate-muted">
                          {d.stream === 'aided' ? 'Aided' : 'Unaided'} · Deleted{' '}
                          {formatDateTime(d.deletedAt)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setConfirmKey(key)}
                        className="min-h-[36px] rounded-[2px] border border-ink bg-paper px-3 text-xs font-semibold text-ink hover:bg-surface-alt"
                      >
                        Restore
                      </button>
                    </div>
                    {confirmKey === key && (
                      <div className="flex flex-col gap-2 border border-amber bg-surface-alt px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between">
                        <p className="text-ink">
                          Restore <strong>{formatCourseStandalone({ name: d.name, stream: d.stream })}</strong>?
                        </p>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={busyKey === key}
                            onClick={() =>
                              void handleRestore(
                                `/api/super-admin/departments/${d.id}/restore`,
                                key,
                                'Course restored.',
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
          )}

          {!loading && kind === 'staff' && staff.length > 0 && (
            <ul className="divide-y divide-rule border border-rule">
              {staff.map((s) => {
                const key = `staff-${s.id}`;
                return (
                  <li key={key} className="space-y-2 px-3 py-3">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <p className="text-sm font-bold text-ink">{s.name}</p>
                        <p className="text-xs text-slate-muted">
                          {s.email} · {s.role === 'super_admin' ? 'Super Admin' : s.role === 'admin' ? 'Placement Officer' : 'Staff Coordinator'} · Deleted {formatDateTime(s.deletedAt)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setConfirmKey(key)}
                        className="min-h-[36px] rounded-[2px] border border-ink bg-paper px-3 text-xs font-semibold text-ink hover:bg-surface-alt"
                      >
                        Restore
                      </button>
                    </div>
                    {confirmKey === key && (
                      <div className="flex flex-col gap-2 border border-amber bg-surface-alt px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between">
                        <p className="text-ink">
                          Restore <strong>{s.name}</strong> ({s.email})? They will return as{' '}
                          <strong>deactivated</strong> until you activate them.
                        </p>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={busyKey === key}
                            onClick={() =>
                              void handleRestore(
                                `/api/super-admin/staff/${s.id}/restore`,
                                key,
                                'Staff account restored as deactivated.',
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
          )}

          {!loading && kind === 'students' && students.length > 0 && (
            <ul className="divide-y divide-rule border border-rule">
              {students.map((s) => {
                const key = `student-${s.id}`;
                return (
                  <li key={key} className="space-y-2 px-3 py-3">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <p className="text-sm font-bold text-ink">
                          {s.registerNo} · {s.name}
                        </p>
                        <p className="text-xs text-slate-muted">
                          {s.email} · Batch {s.batchYear} · Deleted {formatDateTime(s.deletedAt)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setConfirmKey(key)}
                        className="min-h-[36px] rounded-[2px] border border-ink bg-paper px-3 text-xs font-semibold text-ink hover:bg-surface-alt"
                      >
                        Restore
                      </button>
                    </div>
                    {confirmKey === key && (
                      <div className="flex flex-col gap-2 border border-amber bg-surface-alt px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between">
                        <p className="text-ink">
                          Restore <strong>{s.name}</strong> ({s.registerNo})? They will return as{' '}
                          <strong>deactivated</strong> until you activate them.
                        </p>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={busyKey === key}
                            onClick={() =>
                              void handleRestore(
                                `/api/super-admin/students/${s.id}/restore`,
                                key,
                                'Student account restored as deactivated.',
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
          )}
        </div>
      )}
    </section>
  );
}
