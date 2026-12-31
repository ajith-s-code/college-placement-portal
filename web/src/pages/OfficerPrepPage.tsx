import { Download, ExternalLink, Pencil, Plus, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useAuth } from '../auth/AuthContext';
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
import { ApiError, apiRequest } from '../lib/api';
import { formatCourseStandalone } from '../lib/courses';

type PrepCategory = 'aptitude' | 'technical' | 'interview';

interface PrepDepartment {
  id: number;
  name: string;
  stream: 'aided' | 'unaided';
}

interface PrepMaterial {
  id: string;
  title: string;
  category: PrepCategory;
  contentUrl: string;
  fileId: string | null;
  isFile: boolean;
  isAllCourses: boolean;
  departments: PrepDepartment[];
}

const CATEGORY_LABELS: Record<PrepCategory, string> = {
  aptitude: 'Aptitude',
  technical: 'Technical',
  interview: 'Interview',
};

function formatAssignedCourses(item: PrepMaterial): string {
  if (item.isAllCourses) return 'All courses';
  if (item.departments.length === 0) return 'Selected courses';
  const names = item.departments.map((d) => formatCourseStandalone(d));
  if (names.length <= 3) return names.join(', ');
  return `${names.slice(0, 3).join(', ')} +${names.length - 3} more`;
}

export function OfficerPrepPage({
  subNav,
  heading = 'Prep materials',
}: {
  subNav?: ReactNode;
  heading?: string;
} = {}) {
  const { config } = useAuth();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [items, setItems] = useState<PrepMaterial[]>([]);
  const [departments, setDepartments] = useState<DepartmentOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [mode, setMode] = useState<'link' | 'file'>('link');
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<PrepCategory>('aptitude');
  const [contentUrl, setContentUrl] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [isAllCourses, setIsAllCourses] = useState(true);
  const [selectedDeptIds, setSelectedDeptIds] = useState<number[]>([]);
  const [saving, setSaving] = useState(false);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editCategory, setEditCategory] = useState<PrepCategory>('aptitude');
  const [editUrl, setEditUrl] = useState('');
  const [editIsFile, setEditIsFile] = useState(false);
  const [editAllCourses, setEditAllCourses] = useState(true);
  const [editDeptIds, setEditDeptIds] = useState<number[]>([]);

  const loadData = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true);
    setError(null);
    try {
      const [prepRes, deptRes] = await Promise.all([
        apiRequest<{ items: PrepMaterial[] }>('/api/prep?limit=100'),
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
    void loadData(true);
  }, [loadData]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSuccess(null);

    if (!isAllCourses && selectedDeptIds.length === 0) {
      setError('Select at least one course, or choose All courses.');
      return;
    }

    setSaving(true);
    try {
      if (mode === 'link') {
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
      } else {
        if (!file) {
          setError('Choose a file first.');
          setSaving(false);
          return;
        }
        const formData = new FormData();
        formData.append('title', title.trim());
        formData.append('category', category);
        formData.append('isAllCourses', String(isAllCourses));
        formData.append('departmentIds', JSON.stringify(isAllCourses ? [] : selectedDeptIds));
        formData.append('file', file);
        await apiRequest('/api/prep/upload', { method: 'POST', body: formData });
        setFile(null);
        if (fileRef.current) fileRef.current.value = '';
      }
      setTitle('');
      setContentUrl('');
      setIsAllCourses(true);
      setSelectedDeptIds([]);
      await loadData(false);
      setSuccess('Resource added.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add resource.');
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (item: PrepMaterial) => {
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
      await loadData(false);
      setSuccess('Resource updated.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update resource.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      await apiRequest(`/api/prep/${id}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      await loadData(false);
      setSuccess('Resource deleted.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete resource.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="border-b-2 border-ink pb-3">
          <h1 className="text-4xl font-extrabold leading-none text-ink sm:text-5xl">
            {heading}
          </h1>
          <p className="mt-1.5 text-sm text-slate-muted">
            Assign resources to all courses or only selected courses.
          </p>
        </div>

        {subNav}

        {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}
        {error && <ErrorBanner message={error} onRetry={() => void loadData(true)} />}

        <section className="border border-ink bg-paper">
          <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-5">
            <h2 className="font-board text-lg font-bold text-paper">Add resource</h2>
          </div>
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 px-4 py-5 sm:px-5">
            <div role="group" aria-label="Resource type" className="inline-flex border border-ink">
              <button
                type="button"
                aria-pressed={mode === 'link'}
                onClick={() => setMode('link')}
                className={`min-h-[38px] border-r border-ink px-3.5 text-sm font-semibold ${
                  mode === 'link' ? 'bg-board text-paper' : 'bg-paper text-ink'
                }`}
              >
                Website link
              </button>
              <button
                type="button"
                aria-pressed={mode === 'file'}
                disabled={!config.uploadsEnabled}
                onClick={() => setMode('file')}
                className={`min-h-[38px] px-3.5 text-sm font-semibold disabled:opacity-50 ${
                  mode === 'file' ? 'bg-board text-paper' : 'bg-paper text-ink'
                }`}
              >
                Upload file
              </button>
            </div>
            {!config.uploadsEnabled && (
              <p className="text-xs text-slate-muted">
                File uploads are disabled in this demo. You can still add website links.
              </p>
            )}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="prep-title" className="block text-sm font-semibold text-ink">
                  Title
                </label>
                <input
                  id="prep-title"
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm"
                />
              </div>
              <div>
                <label htmlFor="prep-category" className="block text-sm font-semibold text-ink">
                  Category
                </label>
                <select
                  id="prep-category"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as PrepCategory)}
                  className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm"
                >
                  <option value="aptitude">Aptitude</option>
                  <option value="technical">Technical</option>
                  <option value="interview">Interview</option>
                </select>
              </div>
            </div>

            {mode === 'link' ? (
              <div>
                <label htmlFor="prep-url" className="block text-sm font-semibold text-ink">
                  Website URL (https only)
                </label>
                <input
                  id="prep-url"
                  type="url"
                  required
                  placeholder="https://example.edu/guide"
                  value={contentUrl}
                  onChange={(e) => setContentUrl(e.target.value)}
                  className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm"
                />
              </div>
            ) : (
              <div>
                <label htmlFor="prep-file" className="block text-sm font-semibold text-ink">
                  File (PDF, PNG, JPEG, DOCX, XLSX)
                </label>
                <input
                  ref={fileRef}
                  id="prep-file"
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.docx,.xlsx"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                  className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm"
                />
              </div>
            )}

            <div className="space-y-3 border-t border-rule pt-4">
              <fieldset className="space-y-2">
                <legend className="text-sm font-semibold text-ink">Who can see this?</legend>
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
              </fieldset>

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
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-[2px] bg-board px-4 py-2 text-sm font-semibold text-paper hover:bg-ink disabled:opacity-60"
            >
              {mode === 'link' ? (
                <Plus className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Upload className="h-4 w-4" aria-hidden="true" />
              )}
              {saving ? 'Saving…' : 'Add resource'}
            </button>
          </form>
        </section>

        {loading && <LoadingBoard label="Loading resources…" />}
        {!loading && items.length === 0 && (
          <EmptyState
            title="No preparation materials yet"
            description="Add a website link or upload a file above."
          />
        )}
        {!loading && items.length > 0 && (
          <ul className="divide-y divide-rule border border-ink bg-paper">
            {items.map((item) => (
              <li key={item.id} className="space-y-3 px-4 py-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="text-base font-bold text-ink">{item.title}</p>
                    <p className="text-xs font-semibold text-slate-muted">
                      {CATEGORY_LABELS[item.category]} ·{' '}
                      {item.isFile ? 'Uploaded file' : 'Opens another website'} ·{' '}
                      <span className="text-ink">{formatAssignedCourses(item)}</span>
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {item.isFile ? (
                      <a
                        href={item.contentUrl}
                        download
                        className="inline-flex min-h-[38px] items-center gap-1 rounded-[2px] border border-ink bg-paper px-3 text-sm font-semibold text-ink"
                      >
                        <Download className="h-4 w-4" aria-hidden="true" />
                        Download
                      </a>
                    ) : (
                      <a
                        href={item.contentUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[38px] items-center gap-1 rounded-[2px] border border-ink bg-paper px-3 text-sm font-semibold text-ink"
                      >
                        Open link
                        <ExternalLink className="h-4 w-4" aria-hidden="true" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => (editingId === item.id ? setEditingId(null) : startEdit(item))}
                      className="inline-flex min-h-[38px] items-center gap-1 rounded-[2px] border border-ink bg-paper px-3 text-sm font-semibold text-ink"
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      {editingId === item.id ? 'Close' : 'Edit'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(null);
                        setConfirmDeleteId(item.id);
                      }}
                      className="min-h-[38px] rounded-[2px] border border-red bg-paper px-3 text-sm font-semibold text-red"
                    >
                      Delete
                    </button>
                  </div>
                </div>

                {confirmDeleteId === item.id && (
                  <div
                    role="alert"
                    className="flex flex-col gap-3 border border-red/40 border-l-4 border-l-red bg-surface-alt px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <p className="text-sm text-ink">
                      Delete preparation material <strong>{item.title}</strong>? It will be hidden
                      from student and staff Prep lists while history stays intact.
                    </p>
                    <div className="flex shrink-0 gap-2">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleDelete(item.id)}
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

                {editingId === item.id && (
                  <div className="space-y-4 border-t border-rule pt-4">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <label className="block space-y-1">
                        <span className="text-xs font-semibold text-ink">Title</span>
                        <input
                          type="text"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          className="block min-h-[38px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 text-sm"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-semibold text-ink">Category</span>
                        <select
                          value={editCategory}
                          onChange={(e) => setEditCategory(e.target.value as PrepCategory)}
                          className="block min-h-[38px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 text-sm"
                        >
                          <option value="aptitude">Aptitude</option>
                          <option value="technical">Technical</option>
                          <option value="interview">Interview</option>
                        </select>
                      </label>
                    </div>

                    {!editIsFile && (
                      <label className="block space-y-1">
                        <span className="text-xs font-semibold text-ink">
                          Website URL (https only)
                        </span>
                        <input
                          type="url"
                          value={editUrl}
                          onChange={(e) => setEditUrl(e.target.value)}
                          className="block min-h-[38px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 text-sm"
                        />
                      </label>
                    )}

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
                        className="min-h-[38px] rounded-[2px] bg-board px-3.5 text-sm font-semibold text-paper disabled:opacity-60"
                      >
                        {saving ? 'Saving…' : 'Save changes'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3.5 text-sm font-semibold text-ink"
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
