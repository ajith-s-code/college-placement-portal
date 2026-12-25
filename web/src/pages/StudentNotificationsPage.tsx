import { Check } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import {
  EmptyState,
  ErrorBanner,
  LoadingBoard,
  SuccessBanner,
} from '../components/FeedbackStates';
import { ApiError, apiRequest } from '../lib/api';
import { formatShortDate } from '../lib/time';

interface NotificationItem {
  id: string;
  driveId: string | null;
  subject: string;
  message: string;
  isRead: boolean;
  createdAt: string;
}

interface PaginatedNotifications {
  items: NotificationItem[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export function StudentNotificationsPage() {
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PaginatedNotifications | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadAlerts = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true);
    setError(null);
    const params = new URLSearchParams({ page: String(page), limit: '20' });
    if (unreadOnly) params.set('unreadOnly', 'true');

    try {
      const [listRes, countRes] = await Promise.all([
        apiRequest<PaginatedNotifications>(`/api/notifications?${params.toString()}`),
        apiRequest<{ unreadCount: number }>('/api/notifications/unread-count'),
      ]);
      setData(listRes);
      setUnreadCount(countRes.unreadCount);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load alerts.');
    } finally {
      setLoading(false);
    }
  }, [page, unreadOnly]);

  useEffect(() => {
    void loadAlerts(true);
  }, [loadAlerts]);

  const handleMarkRead = async (id: string) => {
    setBusyId(id);
    setSuccess(null);
    try {
      await apiRequest(`/api/notifications/${id}/read`, { method: 'POST' });
      await loadAlerts(false);
      setSuccess('Marked as read.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update alert.');
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkAllRead = async () => {
    setBusyId('all');
    setSuccess(null);
    try {
      await apiRequest('/api/notifications/read-all', { method: 'POST' });
      await loadAlerts(false);
      setSuccess('All alerts marked as read.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update alerts.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-col gap-3 border-b-2 border-ink pb-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-4xl font-extrabold leading-none text-ink sm:text-5xl">Alerts</h1>
            <p className="mt-1.5 text-sm text-slate-muted">
              Drive announcements and application status updates.
            </p>
          </div>
          {unreadCount > 0 && (
            <button
              type="button"
              disabled={busyId === 'all'}
              onClick={() => void handleMarkAllRead()}
              className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 rounded-[2px] border border-ink bg-paper px-3 py-1.5 text-sm font-semibold text-ink hover:bg-surface-alt disabled:opacity-60"
            >
              <Check className="h-4 w-4" aria-hidden="true" />
              Mark all read
            </button>
          )}
        </div>

        <div role="group" aria-label="Filter alerts" className="inline-flex border border-ink bg-paper">
          <button
            type="button"
            aria-pressed={!unreadOnly}
            onClick={() => {
              setUnreadOnly(false);
              setPage(1);
            }}
            className={`min-h-[40px] border-r border-ink px-4 py-1.5 text-sm font-semibold ${
              !unreadOnly ? 'bg-board text-paper' : 'bg-paper text-ink hover:bg-surface-alt'
            }`}
          >
            All
          </button>
          <button
            type="button"
            aria-pressed={unreadOnly}
            onClick={() => {
              setUnreadOnly(true);
              setPage(1);
            }}
            className={`min-h-[40px] px-4 py-1.5 text-sm font-semibold ${
              unreadOnly ? 'bg-board text-paper' : 'bg-paper text-ink hover:bg-surface-alt'
            }`}
          >
            Unread ({unreadCount})
          </button>
        </div>

        {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}
        {loading && <LoadingBoard label="Loading alerts…" />}
        {!loading && error && <ErrorBanner message={error} onRetry={() => void loadAlerts(true)} />}

        {!loading && !error && data && (
          <>
            {data.items.length === 0 ? (
              <EmptyState
                title={unreadOnly ? 'You are all caught up' : 'No alerts yet'}
                description={
                  unreadOnly
                    ? 'You have no unread alerts right now.'
                    : 'New drive announcements and status updates will appear here.'
                }
              />
            ) : (
              <ul className="divide-y divide-rule border border-ink bg-paper">
                {data.items.map((item) => (
                  <li
                    key={item.id}
                    className={`flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-start sm:justify-between ${
                      item.isRead ? 'bg-paper' : 'border-l-4 border-l-board bg-surface-alt'
                    }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-base font-bold leading-snug text-ink">
                          {item.subject}
                        </h2>
                        <span className="text-xs font-semibold text-slate-muted">
                          {formatShortDate(item.createdAt)}
                        </span>
                      </div>
                      <p className="text-sm leading-relaxed text-ink">{item.message}</p>
                      {item.driveId && (
                        <div className="pt-1">
                          <Link
                            to={`/drives/${item.driveId}`}
                            className="text-sm font-semibold text-board hover:underline underline-offset-2"
                          >
                            View drive
                          </Link>
                        </div>
                      )}
                    </div>

                    {!item.isRead && (
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => void handleMarkRead(item.id)}
                        className="min-h-[38px] shrink-0 rounded-[2px] border border-ink bg-paper px-3 py-1 text-sm font-semibold text-ink hover:bg-surface-alt disabled:opacity-60"
                      >
                        {busyId === item.id ? 'Saving…' : 'Mark read'}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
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
