import { Plus, Search } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { AppShell } from '../components/AppShell';
import {
  EmptyState,
  ErrorBanner,
  LoadingBoard,
  SuccessBanner,
} from '../components/FeedbackStates';
import { ApiError, apiRequest } from '../lib/api';

interface CompanyRow {
  id: string;
  name: string;
  website: string | null;
  driveCount: number;
}

interface PaginatedCompanies {
  items: CompanyRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export function OfficerCompaniesPage({
  subNav,
  heading = 'Companies',
}: {
  subNav?: ReactNode;
  heading?: string;
} = {}) {
  const [data, setData] = useState<PaginatedCompanies | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [newName, setNewName] = useState('');
  const [newWebsite, setNewWebsite] = useState('');
  const [saving, setSaving] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editWebsite, setEditWebsite] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const loadCompanies = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true);
    setError(null);
    const params = new URLSearchParams({ page: String(page), limit: '20' });
    if (activeQuery) params.set('q', activeQuery);
    try {
      const res = await apiRequest<PaginatedCompanies>(`/api/officer/companies?${params.toString()}`);
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load companies.');
    } finally {
      setLoading(false);
    }
  }, [page, activeQuery]);

  useEffect(() => {
    void loadCompanies(true);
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
          website: newWebsite.trim() ? newWebsite.trim() : null,
        }),
      });
      setNewName('');
      setNewWebsite('');
      await loadCompanies(false);
      setSuccess('Company added.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add company.');
    } finally {
      setSaving(false);
    }
  };

  const handleUpdate = async (id: string) => {
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      await apiRequest(`/api/officer/companies/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editName.trim(),
          website: editWebsite.trim() ? editWebsite.trim() : null,
        }),
      });
      setEditingId(null);
      await loadCompanies(false);
      setSuccess('Company updated.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update company.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (company: CompanyRow) => {
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      await apiRequest(`/api/officer/companies/${company.id}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      await loadCompanies(false);
      setSuccess(`Company "${company.name}" deleted.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete company.');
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
          <h1 className="text-4xl font-extrabold leading-none text-ink sm:text-5xl">{heading}</h1>
        </div>

        {subNav}

        {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}
        {error && <ErrorBanner message={error} onRetry={() => void loadCompanies(true)} />}

        {/* Add Company Form */}
        <section className="border border-ink bg-paper">
          <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-5">
            <h2 className="font-board text-lg font-bold text-paper">Add company</h2>
          </div>
          <form
            onSubmit={(e) => void handleCreate(e)}
            className="grid grid-cols-1 gap-3 px-4 py-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end sm:px-5"
          >
            <div>
              <label htmlFor="company-name" className="block text-sm font-semibold text-ink">
                Company name
              </label>
              <input
                id="company-name"
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm text-ink focus:border-board"
              />
            </div>
            <div>
              <label htmlFor="company-website" className="block text-sm font-semibold text-ink">
                Website (https, optional)
              </label>
              <input
                id="company-website"
                type="url"
                placeholder="https://example.com"
                value={newWebsite}
                onChange={(e) => setNewWebsite(e.target.value)}
                className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm text-ink focus:border-board"
              />
            </div>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-[2px] bg-board px-4 py-2 text-sm font-semibold text-paper hover:bg-ink disabled:opacity-60"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add company
            </button>
          </form>
        </section>

        {/* Search */}
        <form onSubmit={handleSearch} className="flex gap-2">
          <label htmlFor="company-search" className="sr-only">
            Search companies
          </label>
          <div className="relative flex-1 sm:max-w-xs">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-slate-muted"
              aria-hidden="true"
            />
            <input
              id="company-search"
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search companies…"
              className="block min-h-[40px] w-full rounded-[2px] border border-ink/40 bg-paper py-1.5 pr-3 pl-8 text-sm text-ink focus:border-board"
            />
          </div>
          <button
            type="submit"
            className="min-h-[40px] rounded-[2px] border border-ink bg-paper px-3.5 py-1.5 text-sm font-semibold text-ink hover:bg-surface-alt"
          >
            Search
          </button>
        </form>

        {loading && <LoadingBoard label="Loading companies…" />}

        {!loading && data && (
          <>
            {data.items.length === 0 ? (
              <EmptyState
                title="No companies found"
                description="Add a company above to start posting campus drives."
              />
            ) : (
              <div className="border border-ink bg-paper">
                <div
                  aria-hidden="true"
                  className="font-board hidden grid-cols-[1fr_1fr_6rem_10.5rem] gap-4 border-b border-ink bg-board px-4 py-2.5 text-base font-bold text-paper md:grid"
                >
                  <span>Company</span>
                  <span>Website</span>
                  <span>Drives</span>
                  <span className="text-right">Action</span>
                </div>
                <ul className="divide-y divide-rule">
                  {data.items.map((company) => (
                    <li key={company.id} className="px-4 py-3.5">
                      {editingId === company.id ? (
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_1fr_auto] md:items-end">
                          <div>
                            <label htmlFor={`edit-name-${company.id}`} className="block text-xs font-semibold text-ink">
                              Company name
                            </label>
                            <input
                              id={`edit-name-${company.id}`}
                              type="text"
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                              className="mt-1 block min-h-[40px] w-full rounded-[2px] border border-ink/40 bg-paper px-2.5 py-1 text-sm"
                            />
                          </div>
                          <div>
                            <label htmlFor={`edit-web-${company.id}`} className="block text-xs font-semibold text-ink">
                              Website (https)
                            </label>
                            <input
                              id={`edit-web-${company.id}`}
                              type="url"
                              value={editWebsite}
                              onChange={(e) => setEditWebsite(e.target.value)}
                              className="mt-1 block min-h-[40px] w-full rounded-[2px] border border-ink/40 bg-paper px-2.5 py-1 text-sm"
                            />
                          </div>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void handleUpdate(company.id)}
                              className="min-h-[40px] rounded-[2px] bg-board px-3 py-1 text-sm font-semibold text-paper"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="min-h-[40px] rounded-[2px] border border-ink bg-paper px-3 py-1 text-sm font-semibold text-ink"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-3">
                          <div className="flex flex-col gap-2 md:grid md:grid-cols-[1fr_1fr_6rem_10.5rem] md:items-center md:gap-4">
                            <span className="text-base font-bold text-ink">{company.name}</span>
                            <span className="break-all text-sm text-slate-muted">
                              {company.website || '—'}
                            </span>
                            <span className="text-sm font-semibold text-ink">
                              {company.driveCount} {company.driveCount === 1 ? 'drive' : 'drives'}
                            </span>
                            <div className="flex flex-wrap gap-2 md:justify-end">
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeleteId(null);
                                  setEditingId(company.id);
                                  setEditName(company.name);
                                  setEditWebsite(company.website ?? '');
                                }}
                                className="min-h-[38px] rounded-[2px] border border-ink bg-paper px-3 py-1 text-sm font-semibold text-ink hover:bg-surface-alt"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingId(null);
                                  setConfirmDeleteId(company.id);
                                }}
                                className="min-h-[38px] rounded-[2px] border border-red bg-paper px-3 py-1 text-sm font-semibold text-red hover:bg-surface-alt"
                              >
                                Delete
                              </button>
                            </div>
                          </div>

                          {confirmDeleteId === company.id && (
                            <div
                              role="alert"
                              className="flex flex-col gap-3 border border-red/40 border-l-4 border-l-red bg-surface-alt px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                            >
                              <p className="text-sm text-ink">
                                Delete company <strong>{company.name}</strong>? Deletion is blocked
                                if active drives still belong to it. Past history remains intact.
                              </p>
                              <div className="flex shrink-0 gap-2">
                                <button
                                  type="button"
                                  disabled={saving}
                                  onClick={() => void handleDelete(company)}
                                  className="min-h-[36px] rounded-[2px] bg-red px-3 py-1 text-xs font-semibold text-paper disabled:opacity-60"
                                >
                                  Confirm delete
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="min-h-[36px] rounded-[2px] border border-ink bg-paper px-3 py-1 text-xs font-semibold text-ink"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {data.pagination.totalPages > 1 && (
              <div className="flex items-center justify-between gap-3">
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
