import { Download, ExternalLink, Search, X } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { AppShell } from '../components/AppShell';
import { EmptyState, ErrorBanner, LoadingBoard } from '../components/FeedbackStates';
import { ApiError, apiRequest } from '../lib/api';

type PrepCategory = 'all' | 'aptitude' | 'technical' | 'interview';

interface PrepMaterial {
  id: string;
  title: string;
  category: 'aptitude' | 'technical' | 'interview';
  contentUrl: string;
  fileId: string | null;
  isFile: boolean;
  isAllCourses?: boolean;
  createdAt: string;
}

interface PaginatedPrep {
  items: PrepMaterial[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

const CATEGORIES: ReadonlyArray<{ value: PrepCategory; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'aptitude', label: 'Aptitude' },
  { value: 'technical', label: 'Technical' },
  { value: 'interview', label: 'Interview' },
];

const CATEGORY_LABELS: Record<'aptitude' | 'technical' | 'interview', string> = {
  aptitude: 'Aptitude',
  technical: 'Technical',
  interview: 'Interview',
};

export function StudentPrepPage() {
  const [category, setCategory] = useState<PrepCategory>('all');
  const [queryInput, setQueryInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PaginatedPrep | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadMaterials = useCallback(async () => {
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ page: String(page), limit: '20' });
    if (category !== 'all') params.set('category', category);
    if (activeQuery) params.set('q', activeQuery);

    try {
      const result = await apiRequest<PaginatedPrep>(`/api/prep?${params.toString()}`);
      setData(result);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Could not load preparation resources.',
      );
    } finally {
      setLoading(false);
    }
  }, [category, activeQuery, page]);

  useEffect(() => {
    void loadMaterials();
  }, [loadMaterials]);

  const handleSearch = (event: FormEvent) => {
    event.preventDefault();
    setPage(1);
    setActiveQuery(queryInput.trim());
  };

  const handleClearSearch = () => {
    setQueryInput('');
    setActiveQuery('');
    setPage(1);
  };

  const handleCategoryChange = (next: PrepCategory) => {
    setCategory(next);
    setPage(1);
  };

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="border-b-2 border-ink pb-3">
          <h1 className="text-4xl font-extrabold leading-none text-ink sm:text-5xl">
            Preparation
          </h1>
          <p className="mt-1.5 text-sm text-slate-muted">
            Common resources plus materials selected for your course.
          </p>
        </div>

        {/* Category Filter & Search */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div
            role="group"
            aria-label="Filter by category"
            className="flex flex-wrap border border-ink bg-paper"
          >
            {CATEGORIES.map((cat) => {
              const active = category === cat.value;
              return (
                <button
                  key={cat.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleCategoryChange(cat.value)}
                  className={`min-h-[40px] flex-1 border-r border-ink px-3.5 py-1.5 text-sm font-semibold last:border-r-0 sm:flex-none ${
                    active ? 'bg-board text-paper' : 'bg-paper text-ink hover:bg-surface-alt'
                  }`}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>

          <form onSubmit={handleSearch} className="flex w-full gap-2 sm:w-auto">
            <label htmlFor="prep-search" className="sr-only">
              Search preparation resources
            </label>
            <div className="relative flex-1 sm:w-64">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-slate-muted"
                aria-hidden="true"
              />
              <input
                id="prep-search"
                type="search"
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                placeholder="Search resources…"
                className="block min-h-[40px] w-full rounded-[2px] border border-ink/40 bg-paper py-1.5 pr-8 pl-8 text-sm text-ink focus:border-board"
              />
              {queryInput && (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  aria-label="Clear search"
                  className="absolute top-1/2 right-1 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center text-slate-muted hover:text-ink"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
            <button
              type="submit"
              className="min-h-[40px] shrink-0 rounded-[2px] border border-ink bg-paper px-3.5 py-1.5 text-sm font-semibold text-ink hover:bg-surface-alt"
            >
              Search
            </button>
          </form>
        </div>

        {loading && <LoadingBoard label="Loading resources…" />}
        {!loading && error && (
          <ErrorBanner message={error} onRetry={() => void loadMaterials()} />
        )}

        {!loading && !error && data && (
          <>
            {data.items.length === 0 ? (
              <EmptyState
                title="No resources found"
                description={
                  activeQuery || category !== 'all'
                    ? 'Try a different keyword or switch back to All categories.'
                    : 'No preparation materials have been added yet.'
                }
              />
            ) : (
              <div className="space-y-6">
                {[
                  {
                    key: 'course',
                    heading: 'For your course',
                    items: data.items.filter((item) => item.isAllCourses === false),
                  },
                  {
                    key: 'all',
                    heading: 'For all courses',
                    items: data.items.filter((item) => item.isAllCourses !== false),
                  },
                ]
                  .filter((group) => group.items.length > 0)
                  .map((group) => (
                    <section key={group.key} aria-labelledby={`prep-group-${group.key}`} className="space-y-2">
                      <h2
                        id={`prep-group-${group.key}`}
                        className="font-board text-2xl font-bold text-ink"
                      >
                        {group.heading}
                      </h2>
                      <div className="border border-ink bg-paper">
                        <div
                          aria-hidden="true"
                          className="font-board hidden grid-cols-[1fr_7.5rem_9rem] items-center gap-4 border-b border-ink bg-board px-4 py-2.5 text-base font-bold text-paper md:grid"
                        >
                          <span>Resource</span>
                          <span>Category</span>
                          <span className="text-right">Access</span>
                        </div>
                        <ul className="divide-y divide-rule">
                          {group.items.map((item) => (
                            <li
                              key={item.id}
                              className="flex flex-col gap-3 px-4 py-4 md:grid md:grid-cols-[1fr_7.5rem_9rem] md:items-center md:gap-4"
                            >
                              <div className="min-w-0">
                                <h3 className="text-lg font-bold leading-snug text-ink">
                                  {item.title}
                                </h3>
                                <p className="mt-0.5 text-xs font-semibold text-slate-muted">
                                  {item.isFile ? 'Uploaded file' : 'Opens another website'}
                                </p>
                              </div>

                              <div>
                                <span className="inline-flex rounded-[2px] border border-rule bg-surface-alt px-2.5 py-1 text-xs font-semibold text-ink">
                                  {CATEGORY_LABELS[item.category]}
                                </span>
                              </div>

                              <div className="md:flex md:justify-end">
                                {item.isFile ? (
                                  <a
                                    href={item.contentUrl}
                                    download
                                    className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-[2px] border border-ink bg-paper px-3 py-1.5 text-sm font-semibold text-ink hover:bg-surface-alt md:w-auto"
                                  >
                                    <Download className="h-4 w-4" aria-hidden="true" />
                                    Download
                                  </a>
                                ) : (
                                  <a
                                    href={item.contentUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-[2px] bg-board px-3 py-1.5 text-sm font-semibold text-paper hover:bg-ink md:w-auto"
                                  >
                                    Open link
                                    <ExternalLink className="h-4 w-4" aria-hidden="true" />
                                  </a>
                                )}
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </section>
                  ))}
              </div>
            )}

            {data.pagination.totalPages > 1 && (
              <div className="flex items-center justify-between gap-3 pt-2">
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
      </div>
    </AppShell>
  );
}
