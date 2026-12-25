import { Download, ExternalLink, Plus, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { AppShell } from '../components/AppShell';
import {
  EmptyState,
  ErrorBanner,
  LoadingBoard,
  SuccessBanner,
} from '../components/FeedbackStates';
import { ApiError, apiRequest } from '../lib/api';

type PrepCategory = 'aptitude' | 'technical' | 'interview';

interface PrepMaterial {
  id: string;
  title: string;
  category: PrepCategory;
  contentUrl: string;
  fileId: string | null;
  isFile: boolean;
}

const CATEGORY_LABELS: Record<PrepCategory, string> = {
  aptitude: 'Aptitude',
  technical: 'Technical',
  interview: 'Interview',
};

export function OfficerPrepPage() {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [items, setItems] = useState<PrepMaterial[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [mode, setMode] = useState<'link' | 'file'>('link');
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<PrepCategory>('aptitude');
  const [contentUrl, setContentUrl] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const loadItems = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ items: PrepMaterial[] }>('/api/prep?limit=50');
      setItems(res.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load preparation materials.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadItems(true);
  }, [loadItems]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      if (mode === 'link') {
        await apiRequest('/api/prep', {
          method: 'POST',
          body: JSON.stringify({
            title: title.trim(),
            category,
            contentUrl: contentUrl.trim(),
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
        formData.append('file', file);
        await apiRequest('/api/prep/upload', { method: 'POST', body: formData });
        setFile(null);
        if (fileRef.current) fileRef.current.value = '';
      }
      setTitle('');
      setContentUrl('');
      await loadItems(false);
      setSuccess('Resource added.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add resource.');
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
      await loadItems(false);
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
            Prep materials
          </h1>
        </div>

        {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}
        {error && <ErrorBanner message={error} onRetry={() => void loadItems(true)} />}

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
                onClick={() => setMode('file')}
                className={`min-h-[38px] px-3.5 text-sm font-semibold ${
                  mode === 'file' ? 'bg-board text-paper' : 'bg-paper text-ink'
                }`}
              >
                Upload file
              </button>
            </div>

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
              <li
                key={item.id}
                className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="text-base font-bold text-ink">{item.title}</p>
                  <p className="text-xs font-semibold text-slate-muted">
                    {CATEGORY_LABELS[item.category]} ·{' '}
                    {item.isFile ? 'Uploaded file' : 'Opens another website'}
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
                  {confirmDeleteId === item.id ? (
                    <>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleDelete(item.id)}
                        className="min-h-[38px] rounded-[2px] bg-red px-3 text-sm font-semibold text-paper"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3 text-sm font-semibold text-ink"
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(item.id)}
                      className="min-h-[38px] rounded-[2px] border border-red bg-paper px-3 text-sm font-semibold text-red"
                    >
                      Delete
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </AppShell>
  );
}
