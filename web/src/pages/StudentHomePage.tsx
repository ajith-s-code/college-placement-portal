import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import {
  EmptyState,
  ErrorBanner,
  LoadingBoard,
  SuccessBanner,
} from '../components/FeedbackStates';
import {
  RoundProgressLine,
  type RoundProgressItem,
} from '../components/RoundProgressLine';
import { StatusFlap, type BoardStatus } from '../components/StatusFlap';
import { ApiError, apiRequest } from '../lib/api';
import {
  FORM_STATUS_LABELS,
  formStatusBadgeClass,
  type CompanyFormStatus,
} from '../lib/formStatus';
import { formatDriveDate, formatTimeLeft } from '../lib/time';

interface OpenDrive {
  id: string;
  title: string;
  companyName: string;
  location: string | null;
  packageDetails: string | null;
  driveDate: string;
  deadline: string;
  maxArrears: number | null;
  registrationType?: 'in_portal' | 'company_form';
  registrationUrl?: string | null;
  formStatus?: CompanyFormStatus;
  rejectionReason?: string | null;
  roundCount: number;
  applicationId: string | null;
  applicationStatus: BoardStatus | null;
}

interface StudentApplication {
  applicationId: string;
  driveId: string;
  driveTitle: string;
  companyName: string;
  location: string | null;
  packageDetails: string | null;
  driveDate: string;
  deadline: string;
  driveStatus: 'draft' | 'published' | 'closed' | 'cancelled';
  status: BoardStatus;
  canWithdraw: boolean;
  canReregister: boolean;
  rounds: RoundProgressItem[];
}

interface PaginatedResponse<T> {
  items: T[];
}

function getDriveBoardStatus(drive: OpenDrive): BoardStatus {
  if (drive.applicationStatus) {
    return drive.applicationStatus;
  }
  return 'open';
}

export function StudentHomePage() {
  const [openDrives, setOpenDrives] = useState<OpenDrive[]>([]);
  const [applications, setApplications] = useState<StudentApplication[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(
    null,
  );
  const [busyDriveId, setBusyDriveId] = useState<string | null>(null);
  const [confirmWithdrawId, setConfirmWithdrawId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadBoard = useCallback(async (showLoader = false) => {
    if (showLoader) {
      setLoading(true);
    }
    setError(null);
    try {
      const [drivesRes, appsRes] = await Promise.all([
        apiRequest<PaginatedResponse<OpenDrive>>('/api/student/drives/open?limit=50'),
        apiRequest<PaginatedResponse<StudentApplication>>('/api/student/applications?limit=50'),
      ]);
      setOpenDrives(drivesRes.items);
      setApplications(appsRes.items);
      setNowMs(Date.now());
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Could not load the placement board. Please try again.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBoard(true);
  }, [loadBoard]);

  // Update closing countdowns twice a minute without noisy animations.
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const handleRegister = async (drive: OpenDrive) => {
    setFeedback(null);
    setBusyDriveId(drive.id);
    try {
      const isReregister = drive.applicationStatus === 'withdrawn';
      await apiRequest(`/api/student/drives/${drive.id}/register`, { method: 'POST' });
      await loadBoard(false);
      setFeedback({
        kind: 'success',
        message: isReregister
          ? `Re-registered for ${drive.companyName}.`
          : `Registered for ${drive.companyName}.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof ApiError ? err.message : 'Registration failed.',
      });
    } finally {
      setBusyDriveId(null);
    }
  };

  const handleWithdraw = async (driveId: string, label: string) => {
    setFeedback(null);
    setBusyDriveId(driveId);
    try {
      await apiRequest(`/api/student/drives/${driveId}/withdraw`, { method: 'POST' });
      setConfirmWithdrawId(null);
      await loadBoard(false);
      setFeedback({
        kind: 'success',
        message: `Withdrawn from ${label}.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof ApiError ? err.message : 'Withdrawal failed.',
      });
    } finally {
      setBusyDriveId(null);
    }
  };

  return (
    <AppShell>
      <div className="space-y-8">
        {/* Board Heading */}
        <div className="flex items-end justify-between gap-4 border-b-2 border-ink pb-3">
          <h1 className="text-4xl font-extrabold leading-none text-ink sm:text-5xl">
            Open drives
          </h1>

          <button
            type="button"
            onClick={() => void loadBoard(false)}
            disabled={loading}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-[2px] border border-ink bg-paper px-3 py-1.5 text-sm font-semibold text-ink hover:bg-surface-alt disabled:opacity-60"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Refresh
          </button>
        </div>

        {feedback &&
          (feedback.kind === 'success' ? (
            <SuccessBanner message={feedback.message} onDismiss={() => setFeedback(null)} />
          ) : (
            <ErrorBanner message={feedback.message} />
          ))}

        {loading && <LoadingBoard label="Loading open drives…" />}
        {!loading && error && (
          <ErrorBanner message={error} onRetry={() => void loadBoard(true)} />
        )}

        {/* Departure Board Rows */}
        {!loading && !error && (
          <section aria-label="Open eligible drives ordered by closing time">
            {openDrives.length === 0 ? (
              <EmptyState
                title="No open drives right now"
                description="There are currently no published drives open for your course, batch, and arrears. Check back later or review your applications below."
              />
            ) : (
              <div className="border border-ink bg-paper">
                {/* Solid Board Blue Timetable Header */}
                <div
                  aria-hidden="true"
                  className="font-board hidden grid-cols-[10rem_1fr_8.5rem_9.5rem] items-center gap-4 border-b border-ink bg-board px-4 py-2.5 text-base font-bold tracking-[0.03em] text-paper md:grid"
                >
                  <span>Closes in</span>
                  <span>Company &amp; role</span>
                  <span className="text-center">Status</span>
                  <span className="text-right">Action</span>
                </div>

                <ul className="divide-y divide-rule">
                  {openDrives.map((drive) => {
                    const countdown = formatTimeLeft(drive.deadline, nowMs);
                    const boardStatus = getDriveBoardStatus(drive);
                    const isBusy = busyDriveId === drive.id;
                    const confirmingWithdraw = confirmWithdrawId === drive.id;
                    const metaParts = [
                      drive.location,
                      drive.packageDetails,
                      `Drive ${formatDriveDate(drive.driveDate)}`,
                      drive.roundCount > 0
                        ? `${drive.roundCount} ${drive.roundCount === 1 ? 'round' : 'rounds'}`
                        : null,
                    ].filter(Boolean);

                    return (
                      <li
                        key={drive.id}
                        data-testid={`open-drive-${drive.id}`}
                        className="px-4 py-4 md:grid md:grid-cols-[10rem_1fr_8.5rem_9.5rem] md:items-center md:gap-4"
                      >
                        {/* Time Left — most prominent element on the row */}
                        <div className="flex items-start justify-between gap-3 md:block">
                          <div
                            data-testid={`countdown-${drive.id}`}
                            data-urgent={countdown.urgent ? 'true' : 'false'}
                            className={`inline-flex flex-col rounded-[2px] px-3 py-2 md:w-full ${
                              countdown.urgent
                                ? 'bg-amber text-ink'
                                : 'border border-rule bg-surface-alt text-ink'
                            }`}
                          >
                            <span className="font-board text-3xl font-extrabold leading-none tracking-[0.02em]">
                              {countdown.label}
                            </span>
                            <span className="mt-1 text-sm font-semibold leading-tight text-ink">
                              {countdown.sublabel}
                            </span>
                          </div>
                          <div className="pt-1 md:hidden">
                            {drive.registrationType === 'company_form' ? (
                              <span
                                className={`rounded-[2px] px-2 py-0.5 text-xs font-semibold ${formStatusBadgeClass(drive.formStatus ?? 'not_registered')}`}
                              >
                                {FORM_STATUS_LABELS[drive.formStatus ?? 'not_registered']}
                              </span>
                            ) : (
                              <StatusFlap status={boardStatus} />
                            )}
                          </div>
                        </div>

                        {/* Company & Role */}
                        <div className="mt-3 min-w-0 md:mt-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="text-sm font-semibold text-board">{drive.companyName}</p>
                            {drive.registrationType === 'company_form' && (
                              <span className="rounded-[2px] border border-board px-1.5 py-0.5 text-[11px] font-semibold text-board">
                                Company form
                              </span>
                            )}
                          </div>
                          <h2 className="mt-0.5 text-2xl font-bold leading-tight text-ink">
                            <Link
                              to={`/drives/${drive.id}`}
                              className="hover:text-board hover:underline underline-offset-2"
                            >
                              {drive.title}
                            </Link>
                          </h2>
                          <p className="mt-1 text-sm text-slate-muted">{metaParts.join(' · ')}</p>
                        </div>

                        {/* Status Label (Desktop) */}
                        <div className="hidden justify-center md:flex">
                          {drive.registrationType === 'company_form' ? (
                            <span
                              className={`rounded-[2px] px-2 py-1 text-center text-xs font-semibold ${formStatusBadgeClass(drive.formStatus ?? 'not_registered')}`}
                            >
                              {FORM_STATUS_LABELS[drive.formStatus ?? 'not_registered']}
                            </span>
                          ) : (
                            <StatusFlap status={boardStatus} />
                          )}
                        </div>

                        {/* One Clear Action */}
                        <div className="mt-4 md:mt-0 md:flex md:justify-end">
                          {confirmingWithdraw ? (
                            <div className="flex w-full flex-col gap-2 border border-red/40 bg-surface-alt p-2.5 md:w-auto">
                              <p className="text-xs font-semibold text-ink">
                                Withdraw from {drive.companyName}?
                              </p>
                              {drive.registrationType === 'company_form' && (
                                <p className="text-[11px] text-red">
                                  Does not cancel a submission already sent to the company.
                                </p>
                              )}
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    void handleWithdraw(drive.id, drive.companyName)
                                  }
                                  className="min-h-[38px] flex-1 rounded-[2px] bg-red px-2.5 py-1 text-sm font-semibold text-paper hover:opacity-90 disabled:opacity-60"
                                >
                                  {isBusy ? 'Saving…' : 'Confirm'}
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setConfirmWithdrawId(null)}
                                  className="min-h-[38px] flex-1 rounded-[2px] border border-ink bg-paper px-2.5 py-1 text-sm font-semibold text-ink hover:bg-surface-alt"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : drive.registrationType === 'company_form' ? (
                            <Link
                              to={`/drives/${drive.id}`}
                              className="inline-flex min-h-[44px] w-full items-center justify-center rounded-[2px] bg-board px-4 py-2 text-sm font-semibold text-paper hover:bg-ink md:w-auto md:min-w-[8.5rem]"
                            >
                              {drive.formStatus === 'rejected'
                                ? 'Resubmit'
                                : drive.formStatus === 'submitted' || drive.formStatus === 'confirmed'
                                  ? 'View details'
                                  : 'Company form'}
                            </Link>
                          ) : drive.applicationStatus === null ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleRegister(drive)}
                              className="min-h-[44px] w-full rounded-[2px] bg-board px-4 py-2 text-base font-semibold text-paper hover:bg-ink disabled:opacity-60 md:w-auto md:min-w-[8.5rem]"
                            >
                              {isBusy ? 'Saving…' : 'Register'}
                            </button>
                          ) : drive.applicationStatus === 'withdrawn' ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleRegister(drive)}
                              className="min-h-[44px] w-full rounded-[2px] border-2 border-board bg-paper px-4 py-2 text-base font-semibold text-board hover:bg-surface-alt disabled:opacity-60 md:w-auto md:min-w-[8.5rem]"
                            >
                              {isBusy ? 'Saving…' : 'Re-register'}
                            </button>
                          ) : drive.applicationStatus === 'registered' ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmWithdrawId(drive.id)}
                              className="min-h-[44px] w-full rounded-[2px] border-2 border-ink bg-paper px-4 py-2 text-base font-semibold text-ink hover:bg-surface-alt disabled:opacity-60 md:w-auto md:min-w-[8.5rem]"
                            >
                              Withdraw
                            </button>
                          ) : (
                            <span className="text-sm font-semibold text-slate-muted">
                              In progress
                            </span>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </section>
        )}

        {/* My Applications — Round-by-Round Progress (includes closed drives) */}
        {!loading && !error && (
          <section aria-labelledby="applications-heading" className="space-y-4">
            <div className="border-b-2 border-ink pb-2">
              <h2
                id="applications-heading"
                className="text-3xl font-extrabold leading-none text-ink sm:text-4xl"
              >
                Your applications
              </h2>
              <p className="mt-1 text-sm text-slate-muted">
                Track every round of drives you registered for, including drives that have closed.
              </p>
            </div>

            {applications.length === 0 ? (
              <EmptyState
                title="No applications yet"
                description="Once you register for an open drive above, its round-by-round status will appear here."
              />
            ) : (
              <ul className="divide-y divide-rule border border-ink bg-paper">
                {applications.map((app) => (
                  <li
                    key={app.applicationId}
                    data-testid={`application-${app.driveId}`}
                    className="space-y-4 px-4 py-5"
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-board">{app.companyName}</p>
                        <h3 className="mt-0.5 text-2xl font-bold leading-tight text-ink">
                          <Link
                            to={`/drives/${app.driveId}`}
                            className="hover:text-board hover:underline underline-offset-2"
                          >
                            {app.driveTitle}
                          </Link>
                        </h3>
                        <p className="mt-1 text-sm text-slate-muted">
                          {[
                            app.location,
                            app.packageDetails,
                            `Drive ${formatDriveDate(app.driveDate)}`,
                            app.driveStatus === 'closed'
                              ? 'Drive closed'
                              : app.driveStatus === 'cancelled'
                                ? 'Drive cancelled'
                                : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                      <div className="shrink-0">
                        <StatusFlap status={app.status} />
                      </div>
                    </div>

                    <div className="border-t border-rule pt-4">
                      <RoundProgressLine rounds={app.rounds} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </AppShell>
  );
}
